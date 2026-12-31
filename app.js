// CoRead
// - Buchsuche: Google Books API (Metadaten + Cover), Open Library als Cover-Fallback
// - Login, Bibliothek, Lesestatus, Bewertung und Verbindung zur Freundin: Supabase

const GOOGLE_BOOKS_URL = "https://www.googleapis.com/books/v1/volumes";
const STATUS = { want: "Merkliste", reading: "Lese ich gerade", read: "Abgeschlossen", dropped: "Abgebrochen" };
// Auswahl im Buch: "Möchte ich lesen" = Status want mit Bücherregal-Haken (der Stapel), "Merkliste" = want ohne Haken
const STATUS_CHOICES = [["", "Keine Leseliste"], ["reading", "Lese ich gerade"], ["tbr", "Möchte ich lesen"], ["want", "Merkliste"], ["read", "Abgeschlossen"], ["dropped", "Abgebrochen"]];
function statusChoiceOf(status, owned) {
  if (status === "want") return owned ? "tbr" : "want";
  return status || "";
}

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);

let me = null; // eigenes Profil
let friend = null; // Profil der Freundin (oder null)
const isOwnerOfThea = () => friendNick === "Lindi"; // Zazas Konto führt Theas Bücherregal
const kidsEnabled = () => {
  if (me && typeof me.show_thea === "boolean") return me.show_thea; // im Konto gespeichert (Migration 037)
  try {
    return localStorage.getItem("coread-kids-off") !== "1";
  } catch (e) {
    return true;
  }
};
let myKids = []; // Theas Bücherregal, getrennt von der Bibliothek
let myLibrary = []; // meine Bücher inkl. entry
let libView = "mine"; // "mine" | "friend"
try {
  if (localStorage.getItem("coread-lib-view") === "friend") libView = "friend"; // zuletzt geöffnete Bücherei
} catch (e) {}
let friendNick = "Zaza"; // Spitzname der Freundin (bei Zaza: "Lindi")
let addFrom = null; // Liste, in die beim Hinzufügen von der Startseite gespeichert wird
let libList = "shelf"; // aktive Unterliste in der Bibliothek
let classicReads = []; // BookClub: wer hat welchen Klassiker gelesen ({ user_id, classic_id })

// Unterlisten der Bibliothek: [Schlüssel, Name, Filter]
// Ungelesen = gekauft (im Bücherregal) und will ich noch lesen
function isUnread(b) {
  return b.entry.owned && b.entry.status === "want";
}

const LISTS = [
  ["shelf", "Mein Bücherregal", (b) => b.entry.owned],
  ["unread", "Möchte ich lesen", isUnread],
  // Im Regal, aber ohne Leseliste (Bildbände, Sachbücher …): zählt zum Regal, nicht zum Stapel
  ["none", "Keine Leseliste", (b) => b.entry.owned && !b.entry.status],
  ["read", "Abgeschlossen", (b) => b.entry.status === "read"],
  // Abgebrochen: zählt nicht als gelesen, lässt sich jederzeit wieder aufnehmen (Status auf "Lese ich gerade")
  ["dropped", "Abgebrochen", (b) => b.entry.status === "dropped"],
  // Wunschliste: will ich lesen, habe ich aber noch nicht gekauft
  ["want", "Merkliste", (b) => b.entry.status === "want" && !b.entry.owned],
  // Markiert (⚑): Bücher, die ich später korrigieren will; nur in meiner eigenen Bibliothek
  ["flagged", "Markiert", (b) => !!b.entry.flagKind],
];

// ---------- Buchsuche ----------

function isIsbn(text) {
  const digits = text.replace(/[-\s]/g, "");
  return /^(\d{9}[\dXx]|\d{13})$/.test(digits);
}

function buildQuery(input) {
  const text = input.trim();
  if (isIsbn(text)) return "isbn:" + text.replace(/[-\s]/g, "");
  return text;
}

function openLibraryCover(isbn) {
  return `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
}

// Google-Books-Antwort -> unser einfaches Buchformat
function toBook(item) {
  const v = item.volumeInfo || {};
  const ids = v.industryIdentifiers || [];
  const isbn13 = (ids.find((i) => i.type === "ISBN_13") || {}).identifier;
  const isbn10 = (ids.find((i) => i.type === "ISBN_10") || {}).identifier;
  const isbn = isbn13 || isbn10 || null;

  const links = v.imageLinks || {};
  let cover = links.thumbnail || links.smallThumbnail || null;
  if (cover) cover = cover.replace("http://", "https://");
  if (!cover && isbn) cover = openLibraryCover(isbn);

  return {
    id: item.id,
    title: v.title || "Ohne Titel",
    subtitle: v.subtitle || "",
    authors: v.authors || [],
    publisher: v.publisher || "",
    publishedDate: v.publishedDate || "",
    pages: v.pageCount || null,
    language: v.language || "",
    categories: v.categories || [],
    description: v.description || "",
    isbn,
    cover,
    fallbackCover: isbn ? openLibraryCover(isbn) : null,
  };
}

async function searchGoogle(input, lang, start = 0) {
  const params = new URLSearchParams({
    q: buildQuery(input),
    maxResults: "20",
    printType: "books",
  });
  if (lang) params.set("langRestrict", lang);
  if (start > 0) params.set("startIndex", String(start));
  if (typeof GOOGLE_BOOKS_KEY !== "undefined" && GOOGLE_BOOKS_KEY) params.set("key", GOOGLE_BOOKS_KEY);
  const res = await fetch(`${GOOGLE_BOOKS_URL}?${params}`);
  if (!res.ok) throw new Error(`Google Books Fehler ${res.status}`);
  const data = await res.json();
  return (data.items || []).map(toBook);
}

// Ersatzquelle, falls Google Books nicht antwortet (z. B. wegen Anfragelimit)
async function searchOpenLibrary(input, lang) {
  const text = input.trim();
  const params = new URLSearchParams({
    limit: "20",
    fields:
      "key,title,subtitle,author_name,publisher,first_publish_year,number_of_pages_median,language,subject,isbn,cover_i",
  });
  if (isIsbn(text)) params.set("q", "isbn:" + text.replace(/[-\s]/g, ""));
  else params.set("q", text);
  if (lang) params.set("lang", lang);
  const res = await fetch(`https://openlibrary.org/search.json?${params}`);
  if (!res.ok) throw new Error(`Open Library Fehler ${res.status}`);
  const data = await res.json();
  return (data.docs || []).map((d) => {
    const isbn = (d.isbn || []).find((i) => i.length === 13) || (d.isbn || [])[0] || null;
    const cover = d.cover_i
      ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg`
      : isbn
        ? openLibraryCover(isbn)
        : null;
    return {
      id: "ol:" + d.key,
      title: d.title || "Ohne Titel",
      subtitle: d.subtitle || "",
      authors: d.author_name || [],
      publisher: (d.publisher || [])[0] || "",
      publishedDate: d.first_publish_year ? String(d.first_publish_year) : "",
      pages: d.number_of_pages_median || null,
      language: (d.language || [])[0] || "",
      categories: (d.subject || []).slice(0, 3),
      description: "",
      isbn,
      cover,
      fallbackCover: isbn ? openLibraryCover(isbn) : null,
    };
  });
}

// Open Library kennt zu einer ISBN die genaue Ausgabe (Titel und Autor:in dieser Ausgabe), nicht nur das Werk
async function lookupOlEdition(isbn) {
  const res = await fetch(`https://openlibrary.org/api/books?${new URLSearchParams({ bibkeys: "ISBN:" + isbn, format: "json", jscmd: "data" })}`);
  if (!res.ok) throw new Error(`Open Library Fehler ${res.status}`);
  const d = (await res.json())["ISBN:" + isbn];
  if (!d || !d.title) return [];
  return [{
    id: "olisbn:" + isbn,
    title: d.title,
    subtitle: d.subtitle || "",
    authors: (d.authors || []).map((a) => a.name).filter(Boolean),
    publisher: ((d.publishers || [])[0] || {}).name || "",
    publishedDate: d.publish_date || "",
    pages: d.number_of_pages || null,
    language: "",
    categories: ((d.subjects || []).slice(0, 3)).map((x) => x.name).filter(Boolean),
    description: "",
    isbn,
    cover: openLibraryCover(isbn),
    fallbackCover: openLibraryCover(isbn),
  }];
}

// lobid.org (Katalog der Deutschen Nationalbibliothek und der Bibliotheken): sehr zuverlässig für deutsche Bücher,
// auch Kinderbücher. Dort steht pro ISBN der Titel, wie er wirklich auf dem Buch steht.
async function lookupLobid(isbn) {
  const res = await fetch(`https://lobid.org/resources/search?${new URLSearchParams({ q: "isbn:" + isbn, format: "json", size: "3" })}`);
  if (!res.ok) throw new Error(`lobid Fehler ${res.status}`);
  const data = await res.json();
  const flip = (name) => (String(name).includes(",") ? String(name).split(",").slice(1).join(",").trim() + " " + String(name).split(",")[0].trim() : String(name)).trim();
  return (data.member || []).filter((r) => r.title).slice(0, 2).map((r) => {
    const contribs = (r.contribution || []).filter((c) => c.agent && c.agent.label);
    const authorsOnly = contribs.filter((c) => (c.role || []).some((x) => /aut|cre/i.test(x.id || "")));
    const pub = (r.publication || [])[0] || {};
    const pages = parseInt(String((r.extent || [])[0] || "").match(/\d+/), 10);
    const lang = String(((r.language || [])[0] || {}).id || "").slice(-3);
    return {
      id: "lobid:" + isbn,
      title: r.title,
      subtitle: (r.otherTitleInformation || [])[0] || "",
      authors: (authorsOnly.length ? authorsOnly : contribs).slice(0, 3).map((c) => flip(c.agent.label)),
      publisher: (pub.publishedBy || [])[0] || "",
      publishedDate: String(pub.startDate || ""),
      pages: Number.isFinite(pages) ? pages : null,
      language: lang === "ger" ? "de" : lang === "eng" ? "en" : "",
      categories: [],
      description: "",
      isbn,
      cover: null,
    };
  });
}

// Gescannte oder eingetippte ISBN: ohne Sprachfilter suchen (die ISBN ist eindeutig). Google Books hat manchmal falsche
// Titel oder ISBNs an Büchern (dann kommt ein ganz anderer Titel), deshalb wird zusätzlich Open Library gefragt (genaue
// Ausgabe und Suche). Passen die Titel nicht zusammen, kommen beide Treffer zur Auswahl.
async function searchIsbn(input) {
  const isbn = input.replace(/[-\s]/g, "");
  const [g, o, ed, lb] = await Promise.allSettled([searchGoogle(isbn, ""), searchOpenLibrary(isbn, ""), lookupOlEdition(isbn), lookupLobid(isbn)]);
  if (g.status === "rejected" && o.status === "rejected" && ed.status === "rejected" && lb.status === "rejected") {
    throw new Error(`Die Suche ist gerade nicht erreichbar (${g.reason.message}; ${o.reason.message}).`);
  }
  const fix = (b) => (b.isbn ? b : { ...b, isbn, cover: b.cover || openLibraryCover(isbn), fallbackCover: openLibraryCover(isbn) });
  const google = g.status === "fulfilled" ? g.value : [];
  // Open Library: gefundene Ausgabe trägt die gesuchte ISBN (die Liste im Datensatz gehört zum ganzen Werk)
  const others = [
    ...(lb.status === "fulfilled" ? lb.value : []), // Nationalbibliothek zuerst
    ...(ed.status === "fulfilled" ? ed.value : []),
    ...(o.status === "fulfilled" ? o.value.map((b) => ({ ...b, isbn })) : []),
  ].map(fix);
  if (!google.length) return others;
  if (!others.length) return google.map(fix);
  // Stimmt ein Open-Library-Treffer mit einem Google-Treffer überein (Titel, oder bei englischen Originaltiteln dieselbe
  // Autorin / derselbe Autor), ist alles klar: nur Google zeigen
  const last = (b) => (b.authors || []).map((n) => normName(String(n).split(/\s+/).pop()));
  const same = (a, b) => nameScore(a.title, b.title) >= 0.6 || last(a).some((n) => n && last(b).includes(n));
  if (google.some((gb) => others.some((ob) => same(gb, ob)))) return google.map(fix);
  // Uneinig: Open Library zuerst (dort hängt die ISBN meist an der richtigen Ausgabe), dann Google
  return [...others.slice(0, 2), ...google.slice(0, 2)].map(fix);
}

// Gewählte Sprache zuerst, sonst alles in der Reihenfolge der Quelle (stabil sortiert)
function preferGerman(books, lang) {
  if (!lang) return books;
  const codes = lang === "de" ? /^(de|ger)/ : new RegExp("^" + lang);
  const rank = (b) => (codes.test(String(b.language || "").toLowerCase()) ? 0 : 1);
  return books.map((b, i) => ({ b, i })).sort((x, y) => rank(x.b) - rank(y.b) || x.i - y.i).map((x) => x.b);
}

async function searchBooks(input, lang) {
  if (isIsbn(input.trim())) return searchIsbn(input.trim());
  try {
    // Ohne Sprachfilter suchen und deutsche Ausgaben nach oben sortieren (englische Originale bleiben auffindbar)
    return preferGerman(await searchGoogle(input, ""), lang);
  } catch (googleError) {
    try {
      return preferGerman(await searchOpenLibrary(input, ""), lang);
    } catch (openLibraryError) {
      throw new Error(
        `Die Suche ist gerade nicht erreichbar (${googleError.message}; ${openLibraryError.message}).`
      );
    }
  }
}

// ---------- Datenbank (Supabase) ----------

function dbToBook(b) {
  return {
    id: b.id,
    title: b.title,
    subtitle: b.subtitle || "",
    authors: b.authors || [],
    publisher: b.publisher || "",
    publishedDate: b.published_date || "",
    pages: b.pages,
    language: b.language || "",
    categories: b.categories || [],
    description: b.description || "",
    isbn: b.isbn,
    cover: b.cover,
    fallbackCover: b.isbn ? openLibraryCover(b.isbn) : null,
  };
}

function bookToDb(book) {
  return {
    id: book.id,
    title: book.title,
    subtitle: book.subtitle || null,
    authors: book.authors,
    publisher: book.publisher || null,
    published_date: book.publishedDate || null,
    pages: book.pages,
    language: book.language || null,
    categories: book.categories,
    description: book.description || null,
    isbn: book.isbn,
    cover: book.originalCover !== undefined ? book.originalCover : book.cover,
  };
}

// Bücher in Theas Bücherregal (Spalte thea) wohnen in Thea's Library, nicht in der Bibliothek
// Bewertung in halben Schritten: 3,5 wird als ★★★½ gezeigt
const starText = (n, mark = "★") => mark.repeat(Math.floor(n)) + (n % 1 ? "½" : "");
// Bewertung als Sterne mit echtem halbem Stern (linke Hälfte sichtbar); mit empties auch die leeren Sterne
function starNode(n, mark = "★", empties = false) {
  const wrap = el("span", { className: "rating-stars" }, mark.repeat(Math.floor(n)));
  if (n % 1) wrap.append(el("span", { className: "half-star" }, mark));
  if (empties) wrap.append(el("span", { className: "empty-star" }, (mark === "♥" ? "♡" : "☆").repeat(5 - Math.ceil(n))));
  wrap.setAttribute("aria-label", `${n} von 5`);
  return wrap;
}
const RATING_STEPS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
const rateMark = (b) => (isKidBook(b) ? "♥" : "★"); // Bücher in Theas Bücherregal werden mit Herzen bewertet
const isKidBook = (b) => !!(b.entry && b.entry.thea);

async function fetchLibrary(userId, kidsMode = "exclude") {
  const columns = "status, owned, audiobook, ebook, started_at, finished_at, custom_cover, custom_title, progress_page, progress_mode, progress_chapter, chapters_total, progress_percent, pages_total, rating, books(*)";
  const query = (cols) => sb.from("library_entries").select(cols).eq("user_id", userId).order("added_at", { ascending: false });
  // Neue Spalten (z. B. genres) sind erst nach der Migration da; bis dahin ohne sie laden, damit die Bibliothek nie leer bleibt
  let { data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus, short_note, edition, opinion, opinion_spoiler, fav_character, fav_quote, flag_kind, flag_note");
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus, short_note, edition, opinion, opinion_spoiler, fav_character, fav_quote"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus, short_note, edition, opinion, opinion_spoiler"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus, short_note, edition, opinion"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus, short_note, edition"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus, short_note"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total, series_prequels, series_bonus"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea, series, series_total"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume, thea"));
  if (error) ({ data, error } = await query(columns + ", genres, language, custom_description, volume"));
  if (error) ({ data, error } = await query(columns + ", genres, language"));
  if (error) ({ data, error } = await query(columns + ", genres"));
  if (error) ({ data, error } = await query(columns));
  if (error) throw error;
  const all = data.map((r) => { const ed = r.edition || {}; return {
    ...dbToBook(r.books),
    // gewählte Ausgabe (Migration 043) überschreibt Verlag, Jahr, ISBN, Sprache
    ...(r.edition ? { publisher: ed.publisher || "", publishedDate: ed.publishedDate || "", isbn: ed.isbn || null, language: ed.language || "", fallbackCover: ed.isbn ? openLibraryCover(ed.isbn) : null } : {}),
    edition: r.edition || null,
    title: r.custom_title || r.books.title, // eigener Titel hat Vorrang
    originalTitle: r.books.title,
    pages: r.pages_total || ed.pages || r.books.pages, // eigene Seitenzahl hat Vorrang
    catalogPages: ed.pages || r.books.pages,
    cover: r.custom_cover || ed.cover || r.books.cover,
    originalCover: ed.cover || r.books.cover,
    description: r.custom_description || r.books.description || "",
    originalDescription: r.books.description || "",
    entry: {
      customDescription: r.custom_description || null,
      shortNote: r.short_note || null,
      opinion: r.opinion || null,
      opinionSpoiler: r.opinion_spoiler === true,
      favChar: r.fav_character || null,
      favQuote: r.fav_quote || null,
      flagKind: r.flag_kind || null,
      flagNote: r.flag_note || null,
      volume: r.volume || null,
      thea: !!r.thea,
      series: r.series || null,
      seriesTotal: r.series_total || null,
      seriesPrequels: r.series_prequels || null,
      seriesBonus: r.series_bonus || null,
      customCover: r.custom_cover,
      customTitle: r.custom_title,
      status: r.status,
      owned: r.owned,
      audiobook: r.audiobook,
      ebook: !!r.ebook,
      genres: r.genres || [],
      language: r.language || null,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      progress: r.progress_page,
      progressMode: r.progress_mode,
      progressChapter: r.progress_chapter,
      chaptersTotal: r.chapters_total,
      progressPercent: r.progress_percent,
      pagesTotal: r.pages_total,
      rating: r.rating,
    },
  }; });
  if (kidsMode === "all") return all;
  return all.filter((b) => isKidBook(b) === (kidsMode === "only"));
}

async function saveEntry(book, entry) {
  // Buch im gemeinsamen Katalog ablegen (falls noch nicht vorhanden)
  const { error: bookError } = await sb
    .from("books")
    .upsert(bookToDb(book), { onConflict: "id", ignoreDuplicates: true });
  if (bookError) throw bookError;

  // Fortschritts-Varianten nur schreiben, wenn sie mitgegeben werden (sonst bleiben die Werte erhalten)
  const extra = {};
  if (entry.customTitle !== undefined) extra.custom_title = entry.customTitle || null;
  if (entry.progressMode !== undefined) extra.progress_mode = entry.progressMode;
  if (entry.progressChapter !== undefined) extra.progress_chapter = entry.progressChapter;
  if (entry.chaptersTotal !== undefined) extra.chapters_total = entry.chaptersTotal;
  if (entry.progressPercent !== undefined) extra.progress_percent = entry.progressPercent;
  if (entry.pagesTotal !== undefined) extra.pages_total = entry.pagesTotal;
  if (entry.ebook !== undefined) extra.ebook = !!entry.ebook;
  if (entry.genres !== undefined) extra.genres = entry.genres || [];
  if (entry.language !== undefined) extra.language = entry.language || null;
  if (entry.customDescription !== undefined) extra.custom_description = entry.customDescription || null;
  if (entry.volume !== undefined) extra.volume = entry.volume || null;
  if (entry.shortNote !== undefined) extra.short_note = entry.shortNote || null;
  if (entry.opinion !== undefined) extra.opinion = entry.opinion || null;
  if (entry.opinionSpoiler !== undefined) extra.opinion_spoiler = !!entry.opinionSpoiler;
  if (entry.favChar !== undefined) extra.fav_character = entry.favChar || null;
  if (entry.favQuote !== undefined) extra.fav_quote = entry.favQuote || null;
  if (entry.thea !== undefined) extra.thea = !!entry.thea;
  if (entry.series !== undefined) extra.series = entry.series || null;
  if (entry.seriesTotal !== undefined) extra.series_total = entry.seriesTotal || null;
  if (entry.seriesPrequels !== undefined) extra.series_prequels = entry.seriesPrequels || null;
  if (entry.seriesBonus !== undefined) extra.series_bonus = entry.seriesBonus || null;

  const row = {
      ...extra,
      user_id: me.id,
      book_id: book.id,
      status: entry.status,
      owned: entry.owned,
      audiobook: !!entry.audiobook,
      custom_cover: entry.customCover || null,
      started_at: entry.startedAt,
      finished_at: entry.finishedAt,
      progress_page: entry.progress,
      rating: entry.rating,
  };
  let { error } = await sb.from("library_entries").upsert(row, { onConflict: "user_id,book_id" });
  if (error && /genres|language|custom_description|volume|thea|series|short_note|opinion|opinion_spoiler|fav_character|fav_quote/.test(error.message || "")) {
    // Migration für Genres oder Sprache noch nicht gelaufen: ohne diese Felder speichern
    delete row.short_note;
    delete row.opinion;
    delete row.opinion_spoiler;
    delete row.fav_character;
    delete row.fav_quote;
    delete row.genres;
    delete row.language;
    delete row.custom_description;
    delete row.volume;
    delete row.thea;
    delete row.series;
    delete row.series_total;
    delete row.series_prequels;
    delete row.series_bonus;
    ({ error } = await sb.from("library_entries").upsert(row, { onConflict: "user_id,book_id" }));
  }
  if (error) throw error;
}

async function removeEntry(bookId) {
  const { error } = await sb
    .from("library_entries")
    .delete()
    .eq("user_id", me.id)
    .eq("book_id", bookId);
  if (error) throw error;
}

async function reloadMyLibrary() {
  const all = await fetchLibrary(me.id, "all");
  myLibrary = all.filter((b) => !isKidBook(b));
  myKids = all.filter(isKidBook);
  checkGoalParty();
}

async function loadFriend() {
  friend = null;
  const { data, error } = await sb.from("friendships").select("user_a, user_b");
  if (error || !data.length) return;
  const row = data[0];
  const friendId = row.user_a === me.id ? row.user_b : row.user_a;
  const { data: profile } = await sb.from("profiles").select("*").eq("id", friendId).single();
  friend = profile || null;
}

// ---------- Cover-Upload ----------

// Verkleinert das Bild (max. 600 px breit) und wandelt es in JPEG um
async function resizeToJpeg(file, maxWidth = 480) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxWidth / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Das Bild konnte nicht verarbeitet werden."))),
      "image/jpeg",
      0.82
    );
  });
}

async function uploadCover(book, file) {
  const blob = await resizeToJpeg(file);
  const safeId = book.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const path = `${me.id}/${safeId}-${Date.now()}.jpg`;
  const { error } = await sb.storage.from("covers").upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
  if (error) throw error;
  return sb.storage.from("covers").getPublicUrl(path).data.publicUrl;
}

// Bereits hochgeladene Bilder nachträglich verkleinern (einmal pro Gerät/Konto ausführbar)
async function optimizeMyImages(report) {
  let count = 0;
  let saved = 0;

  for (const b of myLibrary) {
    const url = b.entry && b.entry.customCover;
    if (!url || !url.includes("/covers/")) continue;
    try {
      report(`Prüfe Cover „${b.title}“ …`);
      const blob = await (await fetch(url)).blob();
      if (blob.size < 60000) continue;
      const small = await resizeToJpeg(blob);
      if (small.size > blob.size * 0.9) continue;
      const newUrl = await uploadCover(b, small);
      const { error } = await sb.from("library_entries").update({ custom_cover: newUrl }).eq("user_id", me.id).eq("book_id", b.id);
      if (error) throw error;
      const oldPath = decodeURIComponent(url.split("/covers/")[1].split("?")[0]);
      await sb.storage.from("covers").remove([oldPath]);
      count++;
      saved += blob.size - small.size;
    } catch (err) {
      console.warn("Cover nicht optimiert:", b.title, err);
    }
  }

  const { data: posts } = await sb.from("posts").select("id, images").eq("user_id", me.id);
  for (const p of posts || []) {
    if (!(p.images || []).length) continue;
    report("Prüfe Beitragsfotos …");
    const newImages = [];
    const oldPaths = [];
    try {
      for (const path of p.images) {
        const { data: blob, error } = await sb.storage.from("post-images").download(path);
        if (error || blob.size < 150000) {
          newImages.push(path);
          continue;
        }
        const small = await resizeToJpeg(blob, 1000);
        if (small.size > blob.size * 0.9) {
          newImages.push(path);
          continue;
        }
        const newPath = `${me.id}/${crypto.randomUUID()}.jpg`;
        const { error: upError } = await sb.storage
          .from("post-images")
          .upload(newPath, small, { contentType: "image/jpeg", cacheControl: "31536000" });
        if (upError) throw upError;
        newImages.push(newPath);
        oldPaths.push(path);
        count++;
        saved += blob.size - small.size;
      }
      if (oldPaths.length) {
        const { error } = await sb.from("posts").update({ images: newImages }).eq("id", p.id);
        if (error) throw error;
        await sb.storage.from("post-images").remove(oldPaths);
      }
    } catch (err) {
      console.warn("Beitragsfotos nicht optimiert:", p.id, err);
    }
  }
  return { count, saved };
}

// Vorhandene große Bilder einmalig im Hintergrund verkleinern (neue Bilder werden schon beim Hochladen verkleinert)
function scheduleImageOptimization() {
  const key = "coread-images-optimized-" + me.id;
  try {
    if (localStorage.getItem(key)) return;
  } catch (e) {}
  setTimeout(async () => {
    try {
      const { count } = await optimizeMyImages(() => {});
      try {
        localStorage.setItem(key, "1");
      } catch (e) {}
      if (count) {
        await reloadMyLibrary();
        renderLibrary();
        renderHome();
      }
    } catch (err) {
      console.warn("Bilder-Optimierung übersprungen:", err);
    }
  }, 4000);
}

// ---------- Anzeige-Helfer ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

// ---------- Cover: mehrere Quellen nacheinander, größere Bilder zuerst ----------

const olCover = (isbn, size) => `https://covers.openlibrary.org/b/isbn/${isbn}-${size}.jpg?default=false`;

// Google liefert kleine Vorschaubilder (zoom=1) mit Seitenrand; zoom=2 ist größer und sieht schärfer aus
function googleLarge(url) {
  return url.replace("http://", "https://").replace("&edge=curl", "").replace(/zoom=\d/, "zoom=2");
}

// ISBN-13 (978…) -> ISBN-10, für Anbieter, die nur diese kennen
function isbn10Of(isbn) {
  if (/^\d{9}[\dXx]$/.test(isbn)) return isbn.toUpperCase();
  if (!/^978\d{10}$/.test(isbn)) return null;
  const body = isbn.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(body[i]);
  const check = (11 - (sum % 11)) % 11;
  return body + (check === 10 ? "X" : String(check));
}

// Reihenfolge: gespeichertes Cover (größer, dann wie gespeichert), dann Quellen über die ISBN
function coverCandidates(book) {
  const list = [];
  const add = (u) => { if (u && !list.includes(u)) list.push(u); };
  const c = book.cover;
  if (c && /^https?:\/\/(books|www)\.google\./.test(c)) add(googleLarge(c));
  add(c);
  const isbn = (book.isbn || "").replace(/[^0-9Xx]/g, "");
  if (isbn) {
    add(`https://portal.dnb.de/opac/mvb/cover?isbn=${isbn}`); // Deutsche Nationalbibliothek, gut für deutsche Ausgaben
    if (isbn.length === 13) add(`https://cover.ekz.de/${isbn}.jpg`); // Büchereien-Dienst, viele deutsche Titel
    add(olCover(isbn, "L"));
    const i10 = isbn10Of(isbn);
    if (isbn.length === 13) add(`https://pictures.abebooks.com/isbn/${isbn}-us-300.jpg`); // AbeBooks, viele englische Ausgaben
    if (i10) add(`https://images-na.ssl-images-amazon.com/images/P/${i10}.01.LZZZZZZZ.jpg`); // Amazon; liefert ein Mini-Bild, wenn es keins gibt (wird übersprungen)
    if (i10) add(`https://images-eu.ssl-images-amazon.com/images/P/${i10}.03.LZZZZZZZ.jpg`);
    add(olCover(isbn, "M"));
  }
  add(book.fallbackCover);
  return list;
}

// Suche nach Titel und Autorin, wenn über die ISBN nichts zu finden war (Ergebnis wird auf dem Gerät gemerkt)
const COVER_CACHE_KEY = "coread-cover-cache-v2";
const COVER_RETRY_MS = 7 * 86400000;
function coverCacheGet(id) {
  try {
    const hit = (JSON.parse(localStorage.getItem(COVER_CACHE_KEY)) || {})[id];
    if (hit && (hit.url || Date.now() - hit.at < COVER_RETRY_MS)) return hit;
  } catch (e) {}
  return null;
}
function coverCacheSet(id, url) {
  try {
    const all = JSON.parse(localStorage.getItem(COVER_CACHE_KEY)) || {};
    all[id] = { url: url || null, at: Date.now() };
    localStorage.setItem(COVER_CACHE_KEY, JSON.stringify(all));
  } catch (e) {}
}

let coverQueue = Promise.resolve();
let coverBackoffUntil = 0; // nach "zu viele Anfragen" kurz Pause bei Google
function findCoverOnline(book) {
  const authors = book.authors || [];
  if (!book.title || !authors.length) return Promise.resolve(null);
  const cached = book.id ? coverCacheGet(book.id) : null;
  if (cached) return Promise.resolve(cached.url);
  // nacheinander und mit kleiner Pause, damit die Anbieter nicht blockieren
  const job = coverQueue.then(async () => {
    const title = book.title.replace(/\s*[(\[].*?[)\]]/g, "").trim();
    const author = authors[0];
    let url = null;
    let answered = true; // false, wenn ein Anbieter nicht geantwortet hat: dann kein "nichts gefunden" merken
    const isbn = (book.isbn || "").replace(/[^0-9Xx]/g, "");
    if (isbn) {
      // genau diese Ausgabe bei Open Library nachschlagen (eigene Cover-Nummer)
      try {
        const res = await fetch(`https://openlibrary.org/search.json?${new URLSearchParams({ q: `isbn:${isbn}`, fields: "cover_i", limit: "5" })}`);
        if (res.ok) {
          const doc = ((await res.json()).docs || []).find((d) => d.cover_i);
          if (doc) {
            const u = `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`;
            if (!(await looksBlank(u))) url = u;
          }
        }
      } catch (e) {}
    }
    if (!url) {
      // Apple Books: echte Cover, kostenlos und ohne Schlüssel
      try {
        const q = isbn ? `https://itunes.apple.com/lookup?isbn=${isbn}&entity=ebook&country=de` : null;
        const tries = [q, `https://itunes.apple.com/search?${new URLSearchParams({ term: `${title} ${author}`, media: "ebook", entity: "ebook", country: "de", limit: "10" })}`].filter(Boolean);
        for (const t of tries) {
          const res = await fetch(t);
          if (!res.ok) continue;
          const hit = ((await res.json()).results || []).find((r) => r.artworkUrl100 && (t === q || nameScore(title, r.trackName || "") >= 0.8));
          if (hit) {
            const u = hit.artworkUrl100.replace(/\d+x\d+bb/, "600x600bb");
            if (!(await looksBlank(u, true))) {
              url = u;
              break;
            }
          }
        }
      } catch (e) {}
    }
    try {
      if (url) throw new Error("fertig");
      if (Date.now() < coverBackoffUntil) throw new Error("pause");
      const params = new URLSearchParams({ q: `intitle:${title} inauthor:${author}`, maxResults: "20", printType: "books" });
      if (typeof GOOGLE_BOOKS_KEY !== "undefined" && GOOGLE_BOOKS_KEY) params.set("key", GOOGLE_BOOKS_KEY);
      const res = await fetch(`${GOOGLE_BOOKS_URL}?${params}`);
      if (res.ok) {
        const items = ((await res.json()).items || [])
          .map((it) => it.volumeInfo || {})
          .filter((v) => v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail) && nameScore(title, (v.title || "").replace(/\s*[(\[].*?[)\]]/g, "")) >= 0.8);
        const want = (book.language || "de").toLowerCase();
        items.sort((a, b) => (b.language === want) - (a.language === want));
        for (const v of items) {
          const u = googleLarge(v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
          const u1 = u.replace(/zoom=2/, "zoom=1");
          if (!(await looksBlank(u))) {
            url = u;
            break;
          }
          if (!(await looksBlank(u1))) {
            url = u1;
            break;
          }
        }
      } else {
        answered = false;
        if (res.status === 429 || res.status === 403) coverBackoffUntil = Date.now() + 60000;
      }
    } catch (e) {
      if (!url) answered = false;
    }
    if (!url) {
      try {
        const p = new URLSearchParams({ title, author, limit: "10", fields: "title,cover_i" });
        const res = await fetch(`https://openlibrary.org/search.json?${p}`);
        if (res.ok) {
          const doc = ((await res.json()).docs || []).find((d) => d.cover_i && nameScore(title, d.title || "") >= 0.8);
          if (doc) url = `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`;
        } else answered = false;
      } catch (e) {
        answered = false;
      }
    }
    if (book.id && (url || answered)) coverCacheSet(book.id, url);
    await new Promise((r) => setTimeout(r, 300));
    return url;
  });
  coverQueue = job.catch(() => null);
  return job;
}

// Platzhalter erkennen, ohne Pixel auszulesen (das erlaubt Google nicht): Google liefert für unbekannte Bücher immer dasselbe
// "image not available"-Bild. Wir laden einmal ein Bild mit erfundener ID und merken uns dessen Größe; hat ein Cover genau
// diese Größe, ist es der Platzhalter. Dazu: Bilder, die nicht wie ein Buch-Hochformat aussehen (Logos, Quadrate), fallen raus.
const imgSizeCache = new Map();
function imgSize(url) {
  if (imgSizeCache.has(url)) return imgSizeCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });
  imgSizeCache.set(url, p);
  return p;
}
async function looksBlank(url, trusted, bookId) {
  const size = await imgSize(url);
  if (!size) return true;
  if (size.w < 60 || size.h < 80) return true;
  if (trusted) return false; // selbst gewähltes Cover nicht anzweifeln
  const ratio = size.w / size.h;
  if (ratio > 1.6 || ratio < 0.35) return "soft"; // Kinderbücher sind oft quadratisch oder quer: nur Extremformate (Logos, Banner) aussortieren
  // Gleiche Größe bei mehreren verschiedenen Büchern vom selben Anbieter = Ersatzbild ("leider kein aktuelles Bild vorhanden")
  // Nicht für DNB, ekz, AbeBooks und Amazon: dort prüft der Vergleich mit dem Ersatzbild weiter unten genauer. Bände einer Reihe
  // haben oft dieselbe Bildgröße; ab dem vierten Band galten sonst echte Cover als Ersatzbild (und bekamen das Reihen-Cover).
  if (bookId && !/(openlibrary\.org|mzstatic\.com|google\.|portal\.dnb\.de|cover\.ekz\.de|pictures\.abebooks\.com|ssl-images-amazon\.com)/.test(url)) {
    try {
      const host = new URL(url).hostname;
      const key = host + "|" + size.w + "x" + size.h;
      const all = JSON.parse(localStorage.getItem("coread-psizes")) || {};
      const ids = all[key] || [];
      if (!ids.includes(bookId)) ids.push(bookId);
      all[key] = ids.slice(0, 8);
      localStorage.setItem("coread-psizes", JSON.stringify(all));
      // Nur wenn die Bücher von verschiedenen Autor:innen stammen (Bände einer Reihe teilen sich Format und Autorin)
      const authorOf = (id) => { const b = [...myLibrary, ...myKids].find((x) => x.id === id); return b ? ((b.authors || [])[0] || id).toLowerCase() : id; };
      if (ids.length >= 4 && new Set(ids.map(authorOf)).size >= 3) return "soft";
    } catch (e) {}
  }
  // Deutsche und weitere Anbieter liefern bei unbekannter ISBN ebenfalls immer dasselbe Ersatzbild ("leider kein Bild vorhanden")
  if (/(portal\.dnb\.de|cover\.ekz\.de|pictures\.abebooks\.com|ssl-images-amazon\.com)/.test(url)) {
    const fake = url.replace(/\d{13}/, "9780000000002").replace(/\/P\/\d{9}[\dX]/, "/P/0000000000");
    if (fake !== url) {
      const ph = await imgSize(fake);
      if (ph && ph.w === size.w && ph.h === size.h) return true;
    }
  }
  if (/^https?:\/\/(books|www)\.google\./.test(url)) {
    // Größen, die bei mehreren verschiedenen Büchern vorkommen, sind der Google-Platzhalter (wird auf dem Gerät gemerkt)
    const idm = url.match(/[?&]id=([^&]+)/);
    if (idm) {
      try {
        const key = size.w + "x" + size.h + (/zoom=2/.test(url) ? "z2" : "z1");
        const all = JSON.parse(localStorage.getItem("coread-gsizes")) || {};
        const ids = all[key] || [];
        if (!ids.includes(idm[1])) ids.push(idm[1]);
        all[key] = ids.slice(0, 8);
        localStorage.setItem("coread-gsizes", JSON.stringify(all));
        if (ids.length >= 4) return true;
      } catch (e) {}
    }
    // Die große Fassung (zoom=2) fehlt bei manchen Büchern und wird dann durch "image not available" ersetzt:
    // dann passt das Seitenverhältnis nicht zur kleinen Fassung
    if (/zoom=2/.test(url)) {
      const small = await imgSize(url.replace(/zoom=2/, "zoom=1"));
      if (!small || Math.abs(small.w / small.h - ratio) > 0.05 * ratio || size.h < small.h) return true;
    }
    const fake = url.replace(/([?&](?:id|vid))=[^&]+/, "$1=zzzzzzzzzzzz");
    if (fake !== url) {
      const ph = await imgSize(fake);
      if (ph && ph.w === size.w && ph.h === size.h) return true;
    }
  }
  return false;
}

// Auswahl an Covern zum Aussuchen (Google Books und Open Library, alle Ausgaben dieses Titels)
async function coverChoices(book) {
  const title = book.title.replace(/\s*[(\[].*?[)\]]/g, "").trim();
  const author = (book.authors || [])[0] || "";
  const urls = [];
  const add = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  // Open Library zuerst: liefert nur echte Cover (sonst gibt es keinen Eintrag)
  const tryOl = async (params) => {
    try {
      const res = await fetch(`https://openlibrary.org/search.json?${params}`);
      if (res.ok) {
        for (const d of (await res.json()).docs || []) {
          if (d.cover_i && nameScore(title, d.title || "") >= 0.6) add(`https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`);
        }
      }
    } catch (e) {}
  };
  const isbn = (book.isbn || "").replace(/[^0-9Xx]/g, "");
  // Apple Books: echte Cover zu Titel und Autorin
  try {
    const res = await fetch(`https://itunes.apple.com/search?${new URLSearchParams({ term: `${title} ${author}`.trim(), media: "ebook", entity: "ebook", country: "de", limit: "15" })}`);
    if (res.ok) {
      for (const r of (await res.json()).results || []) {
        if (r.artworkUrl100 && nameScore(title, r.trackName || "") >= 0.6) add(r.artworkUrl100.replace(/\d+x\d+bb/, "600x600bb"));
      }
    }
  } catch (e) {}
  // Quellen zur ISBN dieser Ausgabe (AbeBooks, Amazon, DNB …)
  for (const u of coverCandidates({ ...book, cover: null, fallbackCover: null })) add(u);
  if (isbn) await tryOl(new URLSearchParams({ isbn, limit: "5", fields: "title,cover_i" }));
  const p = new URLSearchParams({ title, limit: "20", fields: "title,cover_i" });
  if (author) p.set("author", author);
  await tryOl(p);
  try {
    const params = new URLSearchParams({ q: `intitle:${title}` + (author ? ` inauthor:${author}` : ""), maxResults: "20", printType: "books" });
    if (typeof GOOGLE_BOOKS_KEY !== "undefined" && GOOGLE_BOOKS_KEY) params.set("key", GOOGLE_BOOKS_KEY);
    const res = await fetch(`${GOOGLE_BOOKS_URL}?${params}`);
    if (res.ok) {
      const found = [];
      for (const it of (await res.json()).items || []) {
        const v = it.volumeInfo || {};
        const link = v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
        if (link && nameScore(title, (v.title || "").replace(/\s*[(\[].*?[)\]]/g, "")) >= 0.6) found.push(googleLarge(link), googleLarge(link).replace(/zoom=2/, "zoom=1"));
      }
      // leere "image not available"-Bilder aussortieren
      found.forEach((u) => add(u));
    }
  } catch (e) {}
  const all = urls.slice(0, 48);
  const ok = await Promise.all(all.map((u) => looksBlank(u).then((bad) => !bad)));
  let good = all.filter((u, i) => ok[i]);
  // Von einem Google-Treffer nur eine Fassung zeigen (große, sonst kleine)
  const seen = new Set();
  good = good.filter((u) => {
    const m = u.match(/[?&]id=([^&]+)/);
    if (!m || !/google\./.test(u)) return true;
    if (seen.has(m[1])) return false;
    seen.add(m[1]);
    return true;
  });
  // Google-Platzhalter ("image not available") haben alle dieselbe Größe: Größen, die bei mehreren Büchern vorkommen, entfernen
  const sizes = await Promise.all(good.map((u) => (/google\./.test(u) ? imgSize(u) : null)));
  const count = {};
  sizes.forEach((z) => { if (z) count[z.w + "x" + z.h] = (count[z.w + "x" + z.h] || 0) + 1; });
  good = good.filter((u, i) => !sizes[i] || count[sizes[i].w + "x" + sizes[i].h] < 3);
  return good.slice(0, 16);
}

// Gemerktes, geprüftes Cover je Buch: spart beim nächsten Mal alle Umwege und Prüfungen
const COVER_OK_KEY = "coread-cover-ok-v1";
function coverOkGet(book) {
  try {
    const hit = (JSON.parse(localStorage.getItem(COVER_OK_KEY)) || {})[book.id];
    if (hit && hit.u && hit.c === (book.cover || "")) return hit.u;
  } catch (e) {}
  return null;
}
function coverOkSet(book, url) {
  if (!book.id || !url) return;
  try {
    const all = JSON.parse(localStorage.getItem(COVER_OK_KEY)) || {};
    if (all[book.id] && all[book.id].u === url && all[book.id].c === (book.cover || "")) return;
    all[book.id] = { u: url, c: book.cover || "" };
    localStorage.setItem(COVER_OK_KEY, JSON.stringify(all));
  } catch (e) {}
}

function coverElement(book) {
  const list = coverCandidates(book);
  const okUrl = coverOkGet(book);
  if (okUrl) { const i = list.indexOf(okUrl); if (i >= 0) list.splice(i, 1); list.unshift(okUrl); }
  if (!list.length && !((book.authors || []).length && book.title)) return el("div", { className: "cover-placeholder" }, "Kein Cover");
  const img = el("img", { alt: "Cover: " + book.title, loading: "lazy", decoding: "async" });
  let next = 0;
  let searched = false;
  // nächste Quelle probieren; zuletzt die Suche nach Titel und Autorin; sonst Platzhalter
  const advance = async () => {
    if (next < list.length) {
      img.src = list[next++];
      return;
    }
    if (!searched) {
      searched = true;
      const url = await findCoverOnline(book);
      if (url && !list.includes(url)) {
        img.src = url;
        return;
      }
    }
    if (softUrl) {
      // Nichts Sicheres gefunden: lieber das unsichere Cover zeigen als gar keins
      forceShow = true;
      img.src = softUrl;
      softUrl = null;
      return;
    }
    img.replaceWith(el("div", { className: "cover-placeholder" }, "Kein Cover"));
  };
  img.onerror = () => { if (!forceShow) advance(); };
  // Manche Anbieter liefern statt eines Fehlers ein winziges Ersatzbild
  let upgraded = false;
  let softUrl = null;
  let forceShow = false;
  img.onload = async () => {
    const src = img.currentSrc || img.src;
    if (forceShow) return;
    const trusted = !!(book.entry && book.entry.customCover && src === book.entry.customCover) || (okUrl && src === okUrl);
    const bad = trusted ? false : await looksBlank(src, trusted, book.id);
    if (bad) {
      if (bad === "soft" && !softUrl) softUrl = src; // unsicher: nur zeigen, wenn sonst nichts gefunden wird
      return advance();
    }
    // Quadratische (z. B. Kinderbücher) und Querformat-Cover nicht beschneiden: quadratisch zeigen
    const ar = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0;
    img.classList.toggle("sq", ar >= 0.85);
    // Ist das Bild klein (wirkt pixelig), im Hintergrund nach einer größeren Fassung suchen
    if (!trusted && !upgraded && img.naturalWidth < 260) {
      upgraded = true;
      let best = { w: img.naturalWidth, url: null };
      const rest = list.slice(next);
      for (const u of rest.slice(0, 8)) {
        if (u === src) continue;
        const sz = await imgSize(u);
        if (sz && sz.w > best.w * 1.3 && !(await looksBlank(u, false, book.id))) best = { w: sz.w, url: u };
      }
      if (best.url && img.isConnected !== false) { img.src = best.url; return; }
    }
    coverOkSet(book, src);
  };
  advance();
  return img;
}

function entryLine(book, listKey, noRating = false) {
  const e = book.entry;
  if (!e) return "";
  const parts = [];
  if (listKey === "shelf") {
    // Im Bücherregal stehen alle Bücher im Regal: nur gelesen / ungelesen anzeigen
    if (e.status === "read") parts.push("Abgeschlossen");
    else if (e.status === "reading") parts.push("Lese ich gerade");
    else if (e.status === "dropped") parts.push("Abgebrochen" + (e.progress != null ? ` (S. ${e.progress})` : ""));
    else parts.push("Ungelesen");
    if (e.rating && !noRating) parts.push(starText(e.rating, rateMark(book)));
    return parts.join(" · ");
  }
  // Auf der Merkliste-Seite nicht unter jeder Kachel nochmal „Merkliste“ schreiben
  if (e.status && !(listKey === "want" && e.status === "want" && !e.owned)) {
    let text = e.status === "want" && e.owned ? "Möchte ich lesen" : STATUS[e.status];
    if (e.status === "dropped" && e.progress != null) text += ` (S. ${e.progress})`;
    parts.push(text);
  }
  if (e.owned && listKey !== "unread") parts.push("Im Regal");
  if (e.rating && !noRating) parts.push(starText(e.rating, rateMark(book)));
  return parts.join(" · ");
}

// Kleine Format-Symbole: Kopfhörer für Hörbücher, Tablet für E-Books (beides möglich)
function audioBadge(book) {
  const e = book.entry;
  if (!e || (!e.audiobook && !e.ebook)) return "";
  const wrap = el("span", { className: "badge-formats" });
  if (e.ebook) {
    const b = el("span", { className: "badge-ebook", title: "E-Book" });
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M10 6.5h4M10 10h4M10 13.5h2.5"/></svg>';
    b.setAttribute("role", "img");
    b.setAttribute("aria-label", "E-Book");
    wrap.append(b);
  }
  if (e.audiobook) {
    const badge = el("span", { className: "badge-audio", title: "Hörbuch" });
    badge.append(el("img", { src: "assets/kopfhoerer.png", alt: "" }));
    badge.setAttribute("role", "img");
    badge.setAttribute("aria-label", "Hörbuch");
    wrap.append(badge);
  }
  return wrap;
}

function bookCard(book, readOnly, listKey) {
  const card = el("button", { className: "card", type: "button" });
  const coverWrap = el("div", { className: "card-cover" }, coverElement(book));
  card.append(
    coverWrap,
    el("div", { className: "title" }, book.title),
    el("div", { className: "author" }, book.authors.join(", "))
  );
  const line = entryLine(book, listKey, true);
  const rated = book.entry && book.entry.rating ? starNode(Number(book.entry.rating), rateMark(book)) : null;
  if (line || rated) card.append(el("div", { className: "meta" }, line, line && rated ? " · " : "", rated || ""));
  const vol = (book.entry && book.entry.volume) || splitVolume(book).volume;
  if (vol) card.append(el("div", { className: "meta card-band" }, volLabel(vol)));
  card.append(audioBadge(book));
  if (!readOnly && book.entry && book.entry.flagKind) card.classList.add("flagged");
  if (!readOnly && book.entry) {
    // Fähnchen auf der Karte: ein Tipp markiert oder entfernt die Markierung (nur für mich)
    const on = !!book.entry.flagKind;
    const flag = el("span", { className: "card-flag" + (on ? " on" : ""), role: "button", tabindex: "0" });
    flag.title = on ? "Markierung entfernen" : "Zum späteren Korrigieren markieren";
    flag.setAttribute("aria-label", flag.title);
    flag.setAttribute("aria-pressed", String(on));
    flag.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>';
    const toggle = async (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      try {
        await setFlag(book.id, on ? null : "mark", null);
      } catch (err) {
        alert("Markieren hat nicht geklappt: " + err.message + (/flag_/.test(err.message || "") ? " (Migration 051 in Supabase ausführen)" : ""));
      }
    };
    flag.onclick = toggle;
    flag.onkeydown = (ev) => { if (ev.key === "Enter" || ev.key === " ") toggle(ev); };
    coverWrap.append(flag);
  }
  if (libSelected.has(book.id)) card.classList.add("selected");
  card.onclick = () => {
    if (libSelectMode && !readOnly && card.closest("#library")) {
      if (libSelected.has(book.id)) libSelected.delete(book.id);
      else libSelected.set(book.id, book);
      card.classList.toggle("selected", libSelected.has(book.id));
      paintSelectBar();
      return;
    }
    showDetail(book, readOnly);
  };
  return card;
}

function renderGrid(container, books, readOnly = false, listKey = null) {
  container.replaceChildren(...books.map((b) => bookCard(b, readOnly, listKey)));
}

function plainText(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html || "";
  return tmp.textContent || "";
}

function fact(label, value) {
  if (!value) return null;
  return el("div", label === "ISBN" || label === "Erschienen" ? { className: "fact-nowrap" } : label === "Verlag" ? { className: "fact-verlag" } : {}, `${label}: ${value}`);
}

function selectField(label, id, options, value) {
  const select = el("select", { id });
  for (const [val, text] of options) {
    const opt = el("option", { value: val }, text);
    if (String(val) === String(value ?? "")) opt.selected = true;
    select.append(opt);
  }
  return el("label", { className: "field" }, label, select);
}

// Datumsfeld zum Tippen (TT.MM.JJJJ, Zahlentastatur am Handy) plus Kalender-Auswahl
function makeDateField(iso) {
  const text = el("input", {
    type: "text",
    inputMode: "numeric",
    placeholder: "TT.MM.JJJJ",
    maxLength: 10,
    autocomplete: "off",
    value: iso ? formatDate(iso) : "",
  });
  text.setAttribute("aria-label", "Datum als TT.MM.JJJJ");

  // Punkte beim Tippen automatisch einfügen: 14032023 -> 14.03.2023
  text.oninput = () => {
    const d = text.value.replace(/\D/g, "").slice(0, 8);
    let out = d.slice(0, 2);
    if (d.length > 2) out += "." + d.slice(2, 4);
    if (d.length > 4) out += "." + d.slice(4);
    text.value = out;
  };

  // Kalender: verstecktes Datumsfeld, dessen Auswahl ins Textfeld übernommen wird
  const picker = el("input", { type: "date", className: "date-native", tabIndex: -1, value: iso || "" });
  picker.setAttribute("aria-hidden", "true");
  picker.onchange = () => {
    if (picker.value) text.value = formatDate(picker.value);
  };
  const calBtn = el("button", { className: "btn secondary small", type: "button" }, "Kalender");
  calBtn.setAttribute("aria-label", "Kalender öffnen");
  calBtn.onclick = () => {
    const parsed = parse();
    if (parsed.value) picker.value = parsed.value;
    try {
      picker.showPicker();
    } catch {
      picker.focus();
      picker.click();
    }
  };

  function parse() {
    const t = text.value.trim();
    if (!t) return { value: null, bad: false };
    const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
    if (!m) return { value: null, bad: true };
    const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(year, month - 1, day);
    const valid =
      date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day && year >= 1900 && year <= 2100;
    if (!valid) return { value: null, bad: true };
    const pad = (n) => String(n).padStart(2, "0");
    return { value: `${year}-${pad(month)}-${pad(day)}`, bad: false };
  }

  return {
    root: el("div", { className: "date-wrap" }, text, calBtn, picker),
    value: () => parse().value,
    bad: () => parse().bad,
  };
}

// preset: Vorbelegung für neue Einträge (kommt vom "+"-Button der jeweiligen Liste)
// ---------- Sprache der Bücher ----------

const EN_WORDS = /\b(the|of|and|a|an|to|in|for|with|from|your|you|my|is|are|how|why|when|who|what|will|this|that|dark|love|girl|night|king|queen|house|book|story|dragon|blood|fire|shadow|heart)\b/g;
const DE_WORDS = /\b(der|die|das|und|ein|eine|im|mit|von|für|zum|zur|nicht|wie|warum|wer|was|wird|dein|deine|mein|meine|liebe|nacht|haus|buch|herz|feuer|schatten|töchter|tochter|abenteuer)\b/g;

// "en", "de" oder "" (unbekannt). Erst die gespeicherte Sprache, dann die ISBN (Sprachraum), zuletzt der Titel.
function bookLang(b) {
  if (b.entry && b.entry.language) return b.entry.language; // von Hand korrigiert
  const l = String(b.language || "").toLowerCase();
  if (l) return /^en/.test(l) ? "en" : /^(de|ger)/.test(l) ? "de" : l.slice(0, 2);
  const isbn = String(b.isbn || "").replace(/[^0-9X]/gi, "");
  if (/^97[89]/.test(isbn) && isbn.length === 13) {
    const group = isbn.slice(3, 4);
    if (group === "0" || group === "1") return "en";
    if (group === "3") return "de";
  }
  const title = String(b.title || "").toLowerCase();
  const en = (title.match(EN_WORDS) || []).length;
  const de = (title.match(DE_WORDS) || []).length + (/[äöüß]/.test(title) ? 1 : 0);
  if (en >= 2 && de === 0) return "en";
  if (de >= 1 && en === 0) return "de";
  // zuletzt die Beschreibung: viele englische oder deutsche Wörter entscheiden
  const desc = String(b.description || "").replace(/<[^>]*>/g, " ").toLowerCase();
  if (desc.length > 60) {
    const e = (desc.match(EN_WORDS) || []).length;
    const d = (desc.match(DE_WORDS) || []).length + (desc.match(/[äöüß]/g) || []).length;
    if (e >= 5 && e > d * 2) return "en";
    if (d >= 5 && d > e * 2) return "de";
  }
  return "";
}

// Band: von Hand hinterlegt, sonst aus dem Untertitel ("Roman. Bd. 3" -> Band 3, Untertitel "Roman")
const VOLUME_RE = /[\s.,;:\-–]*\b(?:Bd|Band|Vol|Volume)\.?\s*(\d+)\b\.?/i;
// Band 0 steht für ein Prequel (Vorgeschichte, nach Handlung); es steht in der Reihe vor Band 1
// 0 und 0,1 = Prequel, 0,2 = Prequel 2 usw. (liegen vor Band 1); ab 101 Bonusausgaben (Bonus 1, 2, …)
const volLabel = (v) => {
  const n = Number(v);
  if (n >= 100) return `Bonus ${n - 100}`;
  if (n >= 0 && n < 1) { const p = Math.round(n * 10); return p <= 1 ? "Prequel" : `Prequel ${p}`; }
  return `Band ${v}`;
};
const volumeOf = (b) => {
  const v = (b.entry && b.entry.volume) || splitVolume(b).volume;
  return v === "" || v == null || isNaN(Number(v)) ? null : Number(v);
};

function splitVolume(book) {
  const sub = String(book.subtitle || "");
  const m = sub.match(VOLUME_RE);
  if (!m) {
    // sonst im Titel suchen (z. B. "Die Saga, Band 2"); der Titel bleibt unverändert
    const t = String(book.originalTitle || book.title || "").match(VOLUME_RE);
    return { volume: t ? t[1] : "", subtitle: sub };
  }
  return { volume: m[1], subtitle: (sub.slice(0, m.index) + sub.slice(m.index + m[0].length)).replace(/^[\s.,;:\-–]+|[\s,;:\-–]+$/g, "") };
}

// Reihe erkennen (nur als Vorschlag): aus Titel/Untertitel ("(Panem, Band 1)", "Panem, Band 1", "Band 2 der Panem-Reihe", "Panem #2")
// und aus den eigenen Reihen (gleiche Autorin, Reihenname steckt im Titel). Gibt { series, volume } oder null zurück.
const SERIES_GENERIC = /^(ein |eine |der |die |das )?(roman|thriller|krimi|kriminalroman|novel|erzählung|erzaehlung|geschichte|fantasyroman|liebesroman|historischer roman|jugendbuch|kinderbuch|sachbuch|ratgeber|band|bd|teil|\d+)\b.*$/i;
function detectSeries(book, library) {
  const VOL = "(?:Bd\\.?|Band|Book|Vol\\.?|Volume|Teil|#)";
  const clean = (s) => String(s || "").replace(/[-\s](?:Reihe|Serie|Series)$/i, "").replace(/^[\s.,;:\-–—"„“'(]+|[\s.,;:\-–—"”“')]+$/g, "").trim();
  const ok = (s) => s.length >= 2 && s.length <= 60 && !SERIES_GENERIC.test(s);
  const texts = [String(book.subtitle || ""), String(book.originalTitle || book.title || ""), String(book.title || "")];
  for (const t of texts) {
    let m = t.match(new RegExp(`\\(([^()]{2,}?)[,:]?\\s*${VOL}\\s*(\\d{1,2})\\)`, "i"));
    if (m && ok(clean(m[1]))) return { series: clean(m[1]), volume: m[2] };
    m = t.match(new RegExp(`${VOL}\\s*(\\d{1,2})\\s+(?:der|des|von|aus)\\s+(?:der\\s+|dem\\s+|den\\s+)?([^.,;:()]{2,})`, "i"));
    if (m && ok(clean(m[2]))) return { series: clean(m[2]), volume: m[1] };
    m = t.match(new RegExp(`^([^:.()]{2,}?)\\s*[,:–-]\\s*${VOL}\\s*(\\d{1,2})\\b`, "i"));
    if (m && ok(clean(m[1]))) return { series: clean(m[1]), volume: m[2] };
    m = t.match(/^([^:.()]{2,}?)\s*#\s*(\d{1,2})\b/);
    if (m && ok(clean(m[1]))) return { series: clean(m[1]), volume: m[2] };
  }
  // eigene Reihen: gleiche Autorin/gleicher Autor und der Reihenname steckt im Titel
  const author = ((book.authors || [])[0] || "").toLowerCase();
  if (author && library) {
    const hay = texts.join(" ").toLowerCase();
    const names = [...new Set(library.filter((b) => b.id !== book.id && b.entry && b.entry.series && ((b.authors || [])[0] || "").toLowerCase() === author).map((b) => b.entry.series))];
    const hit = names.find((n) => hay.includes(n.toLowerCase()));
    if (hit) return { series: hit, volume: splitVolume(book).volume || "" };
  }
  return null;
}

const LANG_NAMES = { en: "Englisch", de: "Deutsch", other: "Andere" };

// ---------- Genres ----------

const DEFAULT_GENRES = ["Krimi", "Thriller", "Fantasy", "Science-Fiction", "Liebesroman", "Historischer Roman", "Roman", "Klassiker", "Horror", "Biografie", "Ratgeber", "Sachbuch", "Humor"];

// Kategorien aus der Buchsuche (meist englisch) in unsere Genre-Namen übersetzen
function suggestGenres(book) {
  const text = (book.categories || []).join(" ").toLowerCase();
  const found = [];
  const add = (re, name) => { if (re.test(text) && !found.includes(name)) found.push(name); };
  add(/thriller|suspense|spannung/, "Thriller");
  add(/mystery|crime|detective|krimi|kriminal/, "Krimi");
  add(/fantasy/, "Fantasy");
  add(/science fiction|sci-fi/, "Science-Fiction");
  add(/romance|liebe/, "Liebesroman");
  add(/historical|historisch/, "Historischer Roman");
  add(/horror/, "Horror");
  add(/biograph|memoir|autobio/, "Biografie");
  add(/self-help|ratgeber|psychology|selbsthilfe/, "Ratgeber");
  add(/classic|klassiker/, "Klassiker");
  add(/humor|comedy|comic fiction/, "Humor");
  if (!found.length) add(/fiction|novel|roman|literary|literatur/, "Roman");
  return found.slice(0, 3);
}

// Genres der eigenen Bibliothek mit Anzahl, häufigste zuerst
function genreCounts(lib) {
  const counts = new Map();
  for (const b of lib) for (const g of (b.entry && b.entry.genres) || []) counts.set(g, (counts.get(g) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
}

// Genre in allen eigenen Einträgen umbenennen (auch zum Zusammenlegen) oder löschen (newName = null)
async function changeGenre(oldName, newName) {
  const todo = myLibrary.filter((b) => (b.entry.genres || []).includes(oldName));
  for (const b of todo) {
    const next = [];
    for (const g of b.entry.genres) {
      const mapped = g === oldName ? newName : g;
      if (mapped && !next.includes(mapped)) next.push(mapped);
    }
    const { error } = await sb.from("library_entries").update({ genres: next }).eq("user_id", me.id).eq("book_id", b.id);
    if (error) throw error;
  }
  await reloadMyLibrary();
  renderLibrary();
  renderHome();
}

// Genres für Bücher ohne Genre vorschlagen: erst aus den gespeicherten Kategorien, dann (nur wenn nötig) online über die ISBN
async function planAutoGenres(onProgress) {
  const plan = new Map();
  const missing = [];
  for (const b of myLibrary) {
    if ((b.entry.genres || []).length) continue;
    const g = suggestGenres(b);
    if (g.length) plan.set(b.id, g);
    else missing.push(b);
  }
  let done = 0;
  let stopped = false;
  for (const b of missing) {
    const isbn = (b.isbn || "").replace(/[^0-9Xx]/g, "");
    onProgress(`Schlage Kategorien nach … ${++done}/${missing.length}`);
    if (!isbn || stopped) continue;
    try {
      const res = await fetch(`${GOOGLE_BOOKS_URL}?${new URLSearchParams({ q: "isbn:" + isbn, maxResults: "1" })}`);
      if (res.status === 429 || res.status === 403) { stopped = true; continue; }
      if (res.ok) {
        const v = (((await res.json()).items || [])[0] || {}).volumeInfo || {};
        const g = suggestGenres({ categories: v.categories || [] });
        if (g.length) plan.set(b.id, g);
      }
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return { plan, total: myLibrary.filter((b) => !(b.entry.genres || []).length).length, stopped };
}

function autoGenreControls() {
  const out = el("p", { className: "meta", role: "status" });
  const btn = el("button", { className: "btn secondary small", type: "button" }, "Genres automatisch vorschlagen");
  const apply = el("button", { className: "btn small", type: "button", hidden: true }, "Übernehmen");
  let result = null;
  btn.onclick = async () => {
    btn.disabled = true;
    apply.hidden = true;
    out.textContent = "Suche …";
    try {
      result = await planAutoGenres((t) => (out.textContent = t));
      const per = new Map();
      for (const gs of result.plan.values()) for (const g of gs) per.set(g, (per.get(g) || 0) + 1);
      const list = [...per.entries()].sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${n}`).join(", ");
      out.textContent = result.plan.size
        ? `Für ${result.plan.size} von ${result.total} Büchern ohne Genre gibt es einen Vorschlag (${list}).` + (result.stopped ? " Die Online-Suche wurde unterbrochen, versuche es später nochmal für den Rest." : "")
        : `Für die ${result.total} Bücher ohne Genre habe ich nichts gefunden` + (result.stopped ? ": Google hat weitere Anfragen kurz gesperrt. Versuche es in ein paar Minuten nochmal." : ". Sie haben keine Kategorie. Du findest sie in der Bibliothek unter „Genre → Ohne Genre“ und kannst sie von Hand zuordnen.");
      apply.hidden = !result.plan.size;
    } catch (err) {
      out.textContent = "Hat nicht geklappt: " + err.message;
    }
    btn.disabled = false;
  };
  apply.onclick = async () => {
    apply.disabled = true;
    let n = 0;
    try {
      for (const [id, genres] of result.plan) {
        out.textContent = `Speichere … ${++n}/${result.plan.size}`;
        const { error } = await sb.from("library_entries").update({ genres }).eq("user_id", me.id).eq("book_id", id);
        if (error) throw error;
      }
      await reloadMyLibrary();
      renderLibrary();
      renderHome();
    } catch (err) {
      out.textContent = "Speichern hat nicht geklappt: " + err.message;
      apply.disabled = false;
    }
  };
  return el("div", { className: "genre-auto" }, el("div", { className: "actions" }, btn, apply), out);
}

// Einstellungen: alle Reihen auf einen Blick; Name und Anzahl Bände gelten für alle Bücher der Reihe
function renderSeriesManage() {
  const box = $("series-manage");
  if (!box) return;
  // laufende Eingabe nicht wegwischen
  if (box.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  const groups = new Map();
  for (const b of myLibrary) {
    const n = b.entry && b.entry.series;
    if (n) groups.set(n, (groups.get(n) || 0) + 1);
  }
  const addNew = el("button", { className: "btn", type: "button" }, "+ Neue Reihe");
  addNew.onclick = newSeriesDialog;
  if (!groups.size) {
    box.replaceChildren(el("p", { className: "meta" }, "Noch keine Reihen."), addNew);
    return;
  }
  const msg = el("p", { className: "meta", role: "status" });
  const ICON_SAVE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h10l4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M8 4v5h7V4"/><rect x="8" y="14" width="8" height="6" rx="1"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>';
  const rows = orderedSeries(groups).map(([name, count]) => {
    const ex = seriesExtrasOf(name);
    const nameIn = el("input", { type: "text", maxLength: 80, value: name });
    nameIn.setAttribute("aria-label", "Name der Reihe");
    const num = (label, value) => {
      const i = el("input", { type: "number", min: "0", max: "99", value: value || "", placeholder: "0" });
      i.setAttribute("aria-label", label);
      return el("label", { className: "series-num" }, el("span", { className: "meta" }, label), i);
    };
    const totalF = num("Bände", seriesTotalOf(name));
    const preF = num("Prequels", ex.prequels);
    const bonF = num("Bonus", ex.bonus);
    const save = el("button", { className: "icon-btn", type: "button", title: "Speichern" });
    save.innerHTML = ICON_SAVE;
    save.setAttribute("aria-label", "Speichern");
    const dissolve = el("button", { className: "icon-btn", type: "button", title: "Reihe auflösen" });
    dissolve.innerHTML = ICON_TRASH;
    dissolve.setAttribute("aria-label", "Reihe auflösen");
    const run = async (upd, ok) => {
      save.disabled = dissolve.disabled = true;
      const { error } = await sb.from("library_entries").update(upd).eq("user_id", me.id).eq("series", name);
      if (error) { msg.textContent = /series_prequels|series_bonus/.test(error.message || "") ? "Migration 040 fehlt noch." : "Konnte nicht gespeichert werden."; save.disabled = dissolve.disabled = false; return; }
      await reloadMyLibrary();
      renderLibrary();
      renderHome();
      const m = $("series-manage").querySelector("[role=status]");
      if (m) m.textContent = ok;
    };
    const val = (f) => { const v = f.querySelector("input").value; return v !== "" && Number(v) > 0 ? Math.min(99, Math.round(Number(v))) : null; };
    save.onclick = () => {
      const newName = nameIn.value.trim();
      if (!newName) { msg.textContent = "Der Name darf nicht leer sein."; return; }
      run({ series: newName, series_total: val(totalF), series_prequels: val(preF), series_bonus: val(bonF) }, `„${newName}“ gespeichert.`);
    };
    dissolve.onclick = async () => {
      if (await askConfirm(`Reihe „${name}“ auflösen? Die ${count} Bücher bleiben in deiner Bibliothek, nur die Zuordnung zur Reihe entfällt.`)) run({ series: null, series_total: null, series_prequels: null, series_bonus: null }, `„${name}“ aufgelöst.`);
    };
    return el("div", { className: "series-manage-row" }, nameIn, el("div", { className: "series-manage-edit" }, totalF, preF, bonF, el("span", { className: "series-manage-spacer" }), save, dissolve));
  });
  box.replaceChildren(el("p", { className: "meta" }, "Deine Reihen: Name und Anzahl (Bände, Prequels, Bonusausgaben) gelten für alle Bücher der Reihe. Mit den Anzahlen erscheinen die Platzhalter auf der Reihen-Seite."), ...rows, addNew, msg);
}

let autoCtl = null;
// Einstellungen: Band aus Untertitel/Titel ("Bd. 3", "Band 3") bei allen meinen Büchern eintragen
function renderVolumeTool() {
  const box = $("volume-tool");
  if (!box) return;
  const todo = () => myLibrary.filter((b) => !(b.entry && b.entry.volume) && splitVolume(b).volume);
  const msg = el("p", { className: "meta", role: "status" });
  const btn = el("button", { className: "btn", type: "button" }, "");
  const label = () => {
    const n = todo().length;
    btn.textContent = n ? `Bände automatisch eintragen (${n})` : "Bände automatisch eintragen";
    btn.disabled = !n;
    if (!n && !msg.textContent) msg.textContent = "Alle erkannten Bände sind schon eingetragen.";
  };
  btn.onclick = async () => {
    const list = todo();
    btn.disabled = true;
    msg.textContent = "Trage Bände ein …";
    let done = 0, failed = 0;
    for (const b of list) {
      const { error } = await sb.from("library_entries").update({ volume: splitVolume(b).volume }).eq("user_id", me.id).eq("book_id", b.id);
      if (error) failed++; else done++;
    }
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
    msg.textContent = failed ? `${done} Bände eingetragen, ${failed} nicht (Migration 030 gelaufen?).` : `${done} Bände eingetragen.`;
    label();
  };
  label();

  // Reihen: Vorschläge zum Abhaken, nichts wird ungefragt eingetragen
  const sBox = el("div", { className: "series-tool" });
  const sMsg = el("p", { className: "meta", role: "status" });
  const sBtn = el("button", { className: "btn", type: "button" }, "Reihen suchen");
  sBtn.onclick = () => {
    const props = [];
    for (const b of myLibrary) {
      if (b.entry && b.entry.series) continue;
      const d = detectSeries(b, myLibrary);
      if (d) props.push({ b, d });
    }
    sBox.replaceChildren();
    if (!props.length) { sMsg.textContent = "Keine neuen Reihen erkannt."; return; }
    sMsg.textContent = `${props.length} Vorschläge. Häkchen weg = nicht übernehmen.`;
    const rows = props.map((p) => {
      const cb = el("input", { type: "checkbox", checked: true });
      const row = el("label", { className: "series-prop" }, cb, el("span", {}, `${p.b.title} → ${p.d.series}${p.d.volume ? ", " + volLabel(p.d.volume) : ""}`));
      return { cb, row, p };
    });
    const apply = el("button", { className: "btn", type: "button" }, "Ausgewählte übernehmen");
    apply.onclick = async () => {
      apply.disabled = true;
      let done = 0, failed = 0;
      for (const { cb, p } of rows) {
        if (!cb.checked) continue;
        const upd = { series: p.d.series };
        if (p.d.volume && !(p.b.entry && p.b.entry.volume)) upd.volume = String(p.d.volume);
        const { error } = await sb.from("library_entries").update(upd).eq("user_id", me.id).eq("book_id", p.b.id);
        if (error) failed++; else done++;
      }
      await reloadMyLibrary();
      renderLibrary();
      renderHome();
      sBox.replaceChildren();
      sMsg.textContent = failed ? `${done} Reihen eingetragen, ${failed} nicht (Migration 038 gelaufen?).` : `${done} Reihen eingetragen.`;
    };
    sBox.append(...rows.map((r) => r.row), apply);
  };
  const intro = (title, text) => el("p", { className: "meta" }, el("strong", {}, title + " "), text);
  box.replaceChildren(
    el("div", { className: "tool-sec" }, intro("Bände:", "Erkennt „Band“ oder „Bd.“ im Untertitel oder Titel deiner Bücher und trägt die Bandnummer bei allen ein, die noch keine haben."), btn, msg),
    el("div", { className: "tool-sec" }, intro("Reihen:", "Schlägt Reihe und Band aus Titel und Untertitel vor. Du entscheidest, was übernommen wird."), sBtn, sMsg, sBox)
  );
}

// ---------- Fehler markieren und melden (Migration 051) ----------
const FLAG_KINDS = [["author", "Falscher Autor"], ["title", "Falscher Titel"], ["cover", "Falsches Cover"], ["blurry", "Cover pixelig"], ["pages", "Falsche Seitenzahl"], ["isbn", "Falsche ISBN"], ["series", "Falsche Reihe oder Band"], ["other", "Sonstiges"]];
const flagKindLabel = (k) => k === "mark" ? "Markiert" : String(k || "").split(",").map((x) => (FLAG_KINDS.find((f) => f[0] === x) || [0, x])[1]).filter(Boolean).join(", ") || "Fehler";
// Zazas Konto meldet Fehler, bei Lindi landen die Meldungen
const canReport = () => !!friend && isOwnerOfThea();

async function setFlag(bookId, kind, note) {
  const { error } = await sb.from("library_entries")
    .update({ flag_kind: kind, flag_note: note || null, flagged_at: kind ? new Date().toISOString() : null })
    .eq("user_id", me.id).eq("book_id", bookId);
  if (error) throw error;
  await reloadMyLibrary();
  renderLibrary();
  renderHome();
  renderKids();
}

// Fehler melden (nur Zaza): Fehlerarten antippen, kurz beschreiben, an Lindi schicken
function openReportDialog(book) {
  const chosen = new Set();
  const chips = el("div", { className: "chips flag-chips" }, ...FLAG_KINDS.map(([v, t]) => {
    const c = el("button", { className: "chip toggle", type: "button" }, t);
    c.onclick = () => { if (chosen.has(v)) chosen.delete(v); else chosen.add(v); c.classList.toggle("on", chosen.has(v)); };
    return c;
  }));
  const note = el("textarea", { rows: 4, maxLength: 500, placeholder: "Was stimmt nicht? Zum Beispiel: Titel zeigt ein anderes Buch, richtige Seitenzahl wäre 412 …" });
  const msg = el("p", { className: "meta", role: "status" });
  const send = el("button", { className: "btn", type: "button" }, `An ${friendNick} melden`);
  send.onclick = async () => {
    if (!chosen.size && !note.value.trim()) { msg.textContent = "Tippe mindestens eine Fehlerart an oder beschreibe den Fehler."; return; }
    send.disabled = true;
    msg.textContent = "";
    const kinds = FLAG_KINDS.map((f) => f[0]).filter((k) => chosen.has(k)).join(",") || "other";
    const text = note.value.trim() || FLAG_KINDS.filter((f) => chosen.has(f[0])).map((f) => f[1]).join(", ");
    const { error } = await sb.rpc("report_book", { p_book_id: book.id, p_title: book.title, p_authors: (book.authors || []).join(", "), p_isbn: book.isbn || null, p_kind: kinds, p_note: text });
    if (error) {
      msg.textContent = "Hat nicht geklappt: " + error.message + (/report_book|book_reports/.test(error.message || "") ? " (Migration 051 in Supabase ausführen)" : "");
      send.disabled = false;
      return;
    }
    msg.textContent = `Gemeldet. ${friendNick} sieht es im Glöckchen.`;
    send.textContent = "Gemeldet ✓";
    renderFlagTool();
    setTimeout(() => $("flag-dialog").close(), 1200);
  };
  $("flag-content").replaceChildren(
    el("div", { className: "title" }, book.title),
    el("div", { className: "author" }, (book.authors || []).join(", ")),
    el("p", { className: "meta" }, "Was stimmt nicht? (mehrere möglich)"),
    chips,
    el("label", { className: "field" }, "Notiz (optional)", note),
    msg,
    el("div", { className: "actions" }, send)
  );
  $("flag-dialog").showModal();
}
$("flag-close").onclick = () => $("flag-dialog").close();

// Einstellungen › Fehler & Meldungen: eigene Markierungen, Meldungen an mich, meine Meldungen
async function renderFlagTool() {
  const box = $("flag-tool");
  if (!box || !me) return;
  const section = (title, ...rows) => el("div", { className: "tool-sec flag-sec" }, el("p", { className: "meta" }, el("strong", {}, title)), ...rows);
  const parts = [];

  let reports = null;
  try {
    const { data, error } = await sb.from("book_reports").select("id, created_at, reporter, recipient, book_id, title, authors, isbn, kind, note, status").order("created_at", { ascending: false }).limit(100);
    if (!error) reports = data;
  } catch (err) {}
  if (reports) {
    const incoming = reports.filter((r) => r.recipient === me.id);
    const outgoing = reports.filter((r) => r.reporter === me.id);
    const inRows = incoming.length ? incoming.map((r) => {
      const info = el("div", { className: "flag-open static" }, el("strong", {}, r.title), el("span", { className: "meta" }, `${flagKindLabel(r.kind)}: ${r.note}`), el("span", { className: "meta" }, `${r.authors || ""}${r.isbn ? " · ISBN " + r.isbn : ""} · ${new Date(r.created_at).toLocaleDateString("de-DE")}${r.status === "done" ? " · erledigt" : ""}`));
      const btns = [];
      const openBtn = el("button", { className: "btn secondary small", type: "button" }, "Buch öffnen");
      openBtn.onclick = async () => {
        openBtn.disabled = true;
        try {
          const all = await fetchLibrary(r.reporter, "all");
          const b = all.find((x) => x.id === r.book_id);
          if (b) showDetail(b, true); else openBtn.textContent = "nicht gefunden";
        } catch (err) { openBtn.textContent = "nicht erreichbar"; }
        openBtn.disabled = false;
      };
      btns.push(openBtn);
      if (r.status === "open") {
        const ok = el("button", { className: "btn small", type: "button" }, "✓ Erledigt");
        ok.onclick = async () => { ok.disabled = true; const { error } = await sb.rpc("resolve_book_report", { p_id: r.id }); if (error) ok.disabled = false; else renderFlagTool(); };
        btns.push(ok);
      }
      return el("div", { className: "flag-row" + (r.status === "done" ? " done" : "") }, info, el("div", { className: "flag-btns" }, ...btns));
    }) : [el("p", { className: "meta" }, "Keine Meldungen.")];
    if (!canReport()) parts.push(section(`Meldungen von ${friendNick}`, ...inRows));
    if (outgoing.length) {
      parts.push(section(`Meine Meldungen an ${friendNick}`, ...outgoing.map((r) => {
        const info = el("div", { className: "flag-open static" }, el("strong", {}, r.title), el("span", { className: "meta" }, `${flagKindLabel(r.kind)}: ${r.note}`), el("span", { className: "meta" }, r.status === "done" ? "erledigt ✓" : "offen"));
        const btns = [];
        if (r.status === "open") {
          const del = el("button", { className: "btn secondary small", type: "button" }, "Zurückziehen");
          del.onclick = async () => { del.disabled = true; const { error } = await sb.from("book_reports").delete().eq("id", r.id); if (error) del.disabled = false; else renderFlagTool(); };
          btns.push(del);
        }
        return el("div", { className: "flag-row" + (r.status === "done" ? " done" : "") }, info, el("div", { className: "flag-btns" }, ...btns));
      })));
    }
  } else if (friend) {
    parts.push(el("p", { className: "meta" }, "Meldungen sind noch nicht eingerichtet: Migration 051 in Supabase ausführen."));
  }
  if (!parts.length) parts.push(el("p", { className: "meta" }, "Keine Meldungen."));
  box.replaceChildren(...parts);
}

function renderGenreManage() {
  const box = $("genre-manage");
  if (!box) return;
  const counts = genreCounts(myLibrary);
  autoCtl = autoCtl || autoGenreControls(); // bleibt bestehen, damit Fortschritt und Ergebnis beim Neuzeichnen nicht verschwinden
  const missing = myLibrary.filter((b) => !(b.entry.genres || []).length).length;
  const auto = missing ? autoCtl : el("span"); // ohne Bücher ohne Genre ist der Knopf überflüssig
  if (!counts.length) {
    box.replaceChildren(auto, el("p", { className: "meta" }, "Noch keine Genres. Du vergibst sie im Fenster eines Buchs oder lässt sie vorschlagen."));
    return;
  }
  const msg = el("p", { className: "meta", role: "status" });
  const rows = counts.map(([name, n]) => {
    const ren = el("button", { className: "btn secondary small", type: "button" }, "Umbenennen");
    ren.onclick = async () => {
      const next = (prompt(`Neuer Name für „${name}“. Gibt es den Namen schon, werden beide zusammengelegt.`, name) || "").trim();
      if (!next || next === name) return;
      try {
        await changeGenre(name, next.slice(0, 40));
      } catch (err) {
        msg.textContent = "Hat nicht geklappt: " + err.message;
      }
    };
    const del = el("button", { className: "btn secondary small", type: "button" }, "Löschen");
    del.onclick = async () => {
      if (!(await askConfirm(`Genre „${name}“ bei ${n} ${n === 1 ? "Buch" : "Büchern"} entfernen? Die Bücher bleiben erhalten.`))) return;
      try {
        await changeGenre(name, null);
      } catch (err) {
        msg.textContent = "Hat nicht geklappt: " + err.message;
      }
    };
    return el("div", { className: "genre-row" }, el("span", { className: "genre-name" }, `${name} (${n})`), ren, del);
  });
  box.replaceChildren(auto, ...rows, msg);
}

// Startseite: meine Liste "Merkliste" als wischbare Cover
function wantTest() {
  return LISTS.find(([key]) => key === "want")[2];
}
function wantCovers(books, readOnly) {
  return books.map((b) => {
    const btn = el("button", { className: "genre-cover", type: "button", title: b.title }, coverElement(b));
    btn.onclick = () => showDetail(b, readOnly);
    return btn;
  });
}
// Startseite: Reihen mit Fortschritt; noch nicht gelesene Bände hellgrau, fehlende Bände als Platzhalter (Vorschau)
// Buch für einen Platz in einer Reihe wählen (leerer Platz, Tausch, Plus, neue Reihe): immer gleich.
// Schritt 1: Suche in der eigenen Bibliothek. Schritt 2: Suche außerhalb; solche Bücher kommen ungelesen (ausgegraut) in die Reihe.
function pickForSeries(name, vol, oldBook, total) {
  const dlg = el("dialog", { className: "sheet series-pick" });
  const form = el("form", { className: "series-pick-form" });
  const q = el("input", { type: "search", placeholder: "Titel, Autor:in oder ISBN", autocomplete: "off", enterKeyHint: "search" });
  const scanBtn = el("button", { className: "btn secondary", type: "button" }, "Scannen");
  const list = el("div", { className: "series-pick-list" });
  const close = () => { clearTimeout(outTimer); outToken++; dlg.close(); dlg.remove(); };
  const finish = async (error) => {
    close();
    if (error) { alert("Konnte nicht gespeichert werden."); return; }
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
  };
  const dropOld = async (b) => {
    if (oldBook && oldBook.id !== b.id) await sb.from("library_entries").update({ series: null, series_total: null }).eq("user_id", me.id).eq("book_id", oldBook.id);
  };
  const chooseOwn = async (b) => {
    const upd = { series: name, volume: String(vol) };
    if (total) upd.series_total = total;
    const { error } = await sb.from("library_entries").update(upd).eq("user_id", me.id).eq("book_id", b.id);
    if (!error) await dropOld(b);
    finish(error);
  };
  const chooseNew = async (b) => {
    list.replaceChildren(el("p", { className: "meta" }, "Speichere …"));
    try {
      await saveEntry(b, { status: null, owned: false, startedAt: null, finishedAt: null, progress: null, rating: null, series: name, volume: String(vol), seriesTotal: total || seriesTotalOf(name), seriesPrequels: seriesExtrasOf(name).prequels, seriesBonus: seriesExtrasOf(name).bonus });
      await dropOld(b);
      finish(null);
    } catch (e) {
      finish(e);
    }
  };
  const row = (b, extra, fn) => {
    const r = el("button", { className: "series-pick-row", type: "button" }, el("strong", {}, b.title), el("span", { className: "meta" }, ((b.authors || [])[0] || "") + extra));
    r.onclick = () => fn(b);
    return r;
  };
  const head = (t) => el("div", { className: "series-pick-head" }, t);
  let outRows = [];
  let outNote = "";
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const cands = myLibrary
      .filter((b) => !(oldBook && b.id === oldBook.id) && !(b.entry && b.entry.series === name && volumeOf(b) === Number(vol)))
      .filter((b) => !t || (b.title + " " + (b.authors || []).join(" ")).toLowerCase().includes(t))
      .sort((a, c) => collator.compare(a.title, c.title))
      .slice(0, 60);
    const own = cands.length ? cands.map((b) => row(b, b.entry && b.entry.series ? ` · jetzt in „${b.entry.series}“` : "", chooseOwn)) : [el("p", { className: "meta" }, t ? "Nichts Passendes in deiner Bibliothek." : "Deine Bibliothek ist leer.")];
    list.replaceChildren(head("In deiner Bibliothek"), ...own, ...(outNote || outRows.length ? [head("Außerhalb der Bibliothek"), ...(outNote ? [el("p", { className: "meta" }, outNote)] : []), ...outRows] : []));
  };
  let outToken = 0;
  let outTimer = 0;
  const searchOut = async () => {
    clearTimeout(outTimer);
    const text = q.value.trim();
    const token = ++outToken;
    if (!text) { outNote = ""; outRows = []; draw(); return; }
    outNote = "Suche außerhalb läuft …";
    outRows = [];
    draw();
    try {
      const own = new Set(myLibrary.map((b) => b.id));
      const res = await searchBooks(text, "de");
      if (token !== outToken) return; // inzwischen neu getippt
      const found = res.filter((b) => !own.has(b.id));
      outNote = found.length ? "Kommt ungelesen (ausgegraut) in die Reihe, nicht auf „Merkliste“." : "Keine weiteren Treffer.";
      outRows = found.slice(0, 20).map((b) => row(b, "", chooseNew));
    } catch (e) {
      if (token !== outToken) return;
      outNote = e.message || "Suche fehlgeschlagen.";
      outRows = [];
    }
    draw();
  };
  // Die Suche außerhalb startet von selbst kurz nach dem Tippen (oder mit Enter)
  q.oninput = () => {
    outToken++;
    outRows = [];
    outNote = "";
    draw();
    clearTimeout(outTimer);
    if (q.value.trim().length >= 3) outTimer = setTimeout(searchOut, 600);
  };
  form.onsubmit = (ev) => { ev.preventDefault(); q.blur(); searchOut(); };
  scanBtn.onclick = () => {
    close();
    sheetFrom = "series";
    seriesTarget = { name, vol };
    if (total) pendingSeries = { name, total };
    homeAddMenu(true);
  };
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
  cancel.onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  form.append(q);
  dlg.append(el("h3", {}, `${name}: ${volLabel(vol)}${oldBook ? " tauschen" : ""}`), form, list, el("div", { className: "series-pick-actions" }, scanBtn), cancel);
  document.body.append(dlg);
  draw();
  dlg.showModal();
}

// Anzahl der Prequels und Bonusausgaben einer Reihe (in den Einstellungen gepflegt)
function seriesExtrasOf(name, lib = myLibrary) {
  const bs = lib.filter((b) => b.entry && b.entry.series === name);
  return {
    prequels: Math.max(0, ...bs.map((b) => b.entry.seriesPrequels || 0)) || null,
    bonus: Math.max(0, ...bs.map((b) => b.entry.seriesBonus || 0)) || null,
  };
}
let pendingSeries = null; // neue Reihe, die noch kein Buch hat: { name, total }
function seriesTotalOf(name) {
  const t = Math.max(0, ...myLibrary.filter((b) => b.entry && b.entry.series === name).map((b) => b.entry.seriesTotal || 0));
  return t || (pendingSeries && pendingSeries.name === name ? pendingSeries.total : null) || null;
}

// Neue Reihe anlegen: Name und Anzahl, dann das erste Buch aus der Bibliothek wählen oder neu suchen/scannen
// Ausgabe wechseln: andere Ausgabe desselben Buchs wählen (Verlag, Jahr, Seiten, ISBN, Cover, Sprache)
// Cover eines Buchs direkt ändern (Suchen, Hochladen oder Standard) und sofort speichern, ohne das Bearbeiten-Formular
async function saveCoverNow(book, entry, url) {
  await saveEntry(book, { status: entry.status, owned: entry.owned, audiobook: entry.audiobook, ebook: entry.ebook, customCover: url, startedAt: entry.startedAt, finishedAt: entry.finishedAt, progress: entry.progress, rating: entry.rating });
  await reloadMyLibrary();
  renderLibrary();
  renderHome();
}
function coverAction(action, book, entry, done) {
  const finish = async (url) => { await saveCoverNow(book, entry, url); done(book.id); };
  if (action === "reset") { finish(null).catch(() => {}); return; }
  if (action === "upload") {
    const fileInput = el("input", { type: "file", accept: "image/*" });
    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      if (!file) return;
      try { await finish(await uploadCover(book, file)); } catch (err) { alert("Upload hat nicht geklappt: " + err.message); }
    };
    fileInput.click();
    return;
  }
  const dlg = el("dialog", { className: "sheet series-pick top-sheet" });
  const close = () => { dlg.close(); dlg.remove(); };
  const msg = el("p", { className: "meta", role: "status" }, "Suche Cover …");
  const choices = el("div", { className: "cover-choices" });
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Schließen");
  cancel.onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  dlg.append(el("h3", {}, "Cover suchen"), msg, choices, cancel);
  document.body.append(dlg);
  dlg.showModal();
  (async () => {
    const urls = await coverChoices(book);
    const loaded = await Promise.all(urls.map((url) => new Promise((resolve) => {
      const probe = new Image();
      probe.onload = () => resolve(probe.naturalWidth >= 60 ? url : null);
      probe.onerror = () => resolve(null);
      probe.src = url;
      setTimeout(() => resolve(null), 8000);
    })));
    const usable = loaded.filter(Boolean);
    msg.textContent = usable.length ? "Tippe auf das passende Cover." : "Leider nichts gefunden. Du kannst ein eigenes Cover hochladen.";
    for (const url of usable) {
      const img = el("img", { src: url, alt: "Cover-Vorschlag", width: 80, height: 120 });
      img.onclick = async () => {
        msg.textContent = "Speichere …";
        try { close(); await finish(url); } catch (err) { alert("Konnte nicht gespeichert werden."); }
      };
      choices.append(img);
    }
  })();
}

function switchEditionDialog(book, done) {
  const dlg = el("dialog", { className: "sheet series-pick edition-dlg" });
  const close = () => { dlg.close(); dlg.remove(); };
  const q = el("input", { type: "search", placeholder: "Titel, Autorin oder ISBN", value: `${String(book.originalTitle || book.title).replace(/\s*[(\[].*?[)\]]/g, "").trim()} ${(book.authors || [])[0] || ""}`.trim() });
  const go = el("button", { className: "btn", type: "button" }, "Ausgaben suchen");
  const list = el("div", { className: "edition-list" });
  const msg = el("p", { className: "meta", role: "status" });
  const apply = async (edition) => {
    msg.textContent = "Speichere …";
    const { error } = await sb.from("library_entries").update({ edition }).eq("user_id", me.id).eq("book_id", book.id);
    if (error) { msg.textContent = /edition/.test(error.message || "") ? "Migration 043 fehlt noch." : "Konnte nicht gespeichert werden."; return; }
    close();
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
    done(book.id);
  };
  const search = async () => {
    msg.textContent = "Suche …";
    list.replaceChildren();
    let res = [];
    try { res = await searchBooks(q.value.trim(), ""); } catch (e) { msg.textContent = "Die Suche ist gerade nicht erreichbar."; return; }
    msg.textContent = res.length ? "Tippe auf deine Ausgabe." : "Nichts gefunden.";
    for (const r of res) {
      const info = [r.publisher, (r.publishedDate || "").slice(0, 4), r.pages ? `${r.pages} S.` : "", bookLang(r) ? bookLang(r).toUpperCase() : "", r.isbn].filter(Boolean).join(" · ");
      const img = el("img", { src: r.cover || "", alt: "", loading: "lazy" });
      img.onerror = () => (img.style.visibility = "hidden");
      const row = el("button", { className: "edition-row", type: "button" }, img, el("span", {}, el("strong", {}, r.title), el("span", { className: "meta" }, info || "–")));
      row.onclick = () => apply({ isbn: r.isbn || null, publisher: r.publisher || "", publishedDate: r.publishedDate || "", pages: r.pages || null, cover: r.cover || null, language: r.language || "" });
      list.append(row);
    }
  };
  go.onclick = search;
  q.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); search(); } });
  const reset = el("button", { className: "btn secondary", type: "button" }, "Ursprüngliche Ausgabe");
  reset.hidden = !book.edition;
  reset.onclick = () => apply(null);
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Schließen");
  cancel.onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  dlg.append(el("h3", {}, "Ausgabe wechseln"), q, go, msg, list, reset, cancel);
  document.body.append(dlg);
  dlg.showModal();
  search();
}

// Reihe bearbeiten (Name, Bände, Prequels, Bonus) direkt auf der Reihen-Seite
function editSeriesDialog(name) {
  const dlg = el("dialog", { className: "sheet series-pick series-edit top-sheet" });
  const close = () => { dlg.close(); dlg.remove(); };
  const ex = seriesExtrasOf(name);
  const nameIn = el("input", { type: "text", maxLength: 80, value: name });
  nameIn.setAttribute("aria-label", "Name der Reihe");
  const num = (label, value) => {
    const i = el("input", { type: "number", min: "0", max: "99", inputMode: "numeric", value: value || "", placeholder: "0" });
    i.setAttribute("aria-label", label);
    return { i, row: el("label", { className: "field" }, label, i) };
  };
  const total = num("Anzahl Bände", seriesTotalOf(name));
  const pre = num("Prequels", ex.prequels);
  const bon = num("Bonus", ex.bonus);
  const msg = el("p", { className: "meta", role: "status" });
  const val = (f) => (f.i.value !== "" && Number(f.i.value) > 0 ? Math.min(99, Math.round(Number(f.i.value))) : null);
  const save = el("button", { className: "btn", type: "button" }, "Speichern");
  save.onclick = async () => {
    const newName = nameIn.value.trim();
    if (!newName) { msg.textContent = "Der Name darf nicht leer sein."; return; }
    save.disabled = true;
    const { error } = await sb.from("library_entries").update({ series: newName, series_total: val(total), series_prequels: val(pre), series_bonus: val(bon) }).eq("user_id", me.id).eq("series", name);
    if (error) { msg.textContent = /series_prequels|series_bonus/.test(error.message || "") ? "Migration 040 fehlt noch." : "Konnte nicht gespeichert werden."; save.disabled = false; return; }
    close();
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
  };
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
  cancel.onclick = close;
  const dissolve = el("button", { className: "link-btn", type: "button" }, "Reihe auflösen");
  dissolve.onclick = async () => {
    if (!(await askConfirm(`Reihe „${name}“ auflösen? Die Bücher bleiben in deiner Bibliothek, nur die Zuordnung zur Reihe entfällt.`))) return;
    const { error } = await sb.from("library_entries").update({ series: null, series_total: null, series_prequels: null, series_bonus: null }).eq("user_id", me.id).eq("series", name);
    if (error) { msg.textContent = "Konnte nicht aufgelöst werden."; return; }
    close();
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
    if (typeof renderSeriesPage === "function") renderSeriesPage();
  };
  dlg.addEventListener("cancel", () => dlg.remove());
  dlg.append(el("h3", {}, "Reihe bearbeiten"), el("label", { className: "field" }, "Name", nameIn), total.row, pre.row, bon.row, save, msg, cancel, dissolve);
  document.body.append(dlg);
  dlg.showModal();
}

function newSeriesDialog() {
  const dlg = el("dialog", { className: "sheet series-pick top-sheet" });
  const close = () => { dlg.close(); dlg.remove(); };
  const nameIn = el("input", { type: "text", maxLength: 80, placeholder: "Name der Reihe, z. B. Panem" });
  const totalIn = el("input", { type: "number", min: "1", max: "99", placeholder: "Anzahl Bände (optional)" });
  const msg = el("p", { className: "meta", role: "status" });
  const read = () => {
    const name = nameIn.value.trim();
    if (!name) { msg.textContent = "Bitte einen Namen eingeben."; return null; }
    const total = totalIn.value !== "" ? Math.max(1, Math.round(Number(totalIn.value))) : null;
    pendingSeries = { name, total };
    return { name, total };
  };
  const next = el("button", { className: "btn", type: "button" }, "Weiter: erstes Buch wählen");
  next.onclick = () => { const r = read(); if (!r) return; close(); pickForSeries(r.name, 1, null, r.total); };
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
  cancel.onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  dlg.append(el("h3", {}, "Neue Reihe"), nameIn, totalIn, next, msg, cancel);
  document.body.append(dlg);
  dlg.showModal();
  nameIn.focus();
}

function seriesGroups(lib = myLibrary) {
  const groups = new Map();
  for (const b of lib) {
    const name = b.entry && b.entry.series;
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(b);
  }
  return groups;
}

// Reihenfolge der Reihen: von Hand sortiert (im Konto, sonst auf diesem Gerät), neue Reihen alphabetisch dahinter
function getSeriesOrder() {
  if (me && Array.isArray(me.series_order)) return me.series_order;
  try { return JSON.parse(localStorage.getItem("coread-series-order") || "[]"); } catch (e) { return []; }
}
async function saveSeriesOrder(names) {
  try { localStorage.setItem("coread-series-order", JSON.stringify(names)); } catch (e) {}
  me.series_order = names;
  const { error } = await sb.from("profiles").update({ series_order: names }).eq("id", me.id);
  if (error) delete me.series_order; // Migration 039 fehlt noch: Reihenfolge nur auf diesem Gerät
}
function orderedSeries(groups, order = getSeriesOrder()) {
  const rank = (n) => { const i = order.indexOf(n); return i < 0 ? 1e6 : i; };
  return [...groups.entries()].sort((a, c) => rank(a[0]) - rank(c[0]) || collator.compare(a[0], c[0]));
}

// Startseite: Teaser, der zur Unterseite "Reihen" führt
function renderHomeSeries() {
  const box = $("home-series");
  if (!box) return;
  const groups = seriesGroups();
  box.hidden = !groups.size;
  renderSeriesPage();
  if (!groups.size) {
    box.replaceChildren();
    return;
  }
  const open = el("button", { className: "want-open", type: "button" }, el("h3", {}, "Reihen"), el("span", { className: "meta" }, `${groups.size} ${groups.size === 1 ? "Reihe" : "Reihen"} ›`));
  open.onclick = () => { seriesFriendView = false; showTab("series"); };
  const covers = orderedSeries(groups).map(([, books]) => sortBooks(books, "series")[0]);
  box.replaceChildren(el("div", { className: "shelf-head" }, open), el("div", { className: "genre-covers" }, ...covers.map((b) => {
    const tile = el("button", { className: "genre-cover", type: "button", title: b.entry.series }, coverElement(b));
    tile.onclick = () => { seriesFriendView = false; showTab("series"); };
    return tile;
  })));
}

// Unterseite "Reihen": alle Reihen mit Plus zum Ergänzen
// Reihen per Ziehen am Griff umsortieren (der Block folgt dem Finger, beim Loslassen wird einsortiert und gespeichert)
function startSeriesDrag(ev, block, box) {
  ev.preventDefault();
  const grip = ev.currentTarget;
  const others = () => [...box.querySelectorAll(".series-block")].filter((b) => b !== block);
  const startY = ev.clientY + window.scrollY;
  let y = ev.clientY;
  let target = null; // Block, vor den eingefügt wird (null = ans Ende)
  block.classList.add("dragging");
  const update = () => {
    block.style.transform = `translateY(${y + window.scrollY - startY}px)`;
    const mid = y;
    target = null;
    for (const b of others()) {
      b.classList.remove("drop-before");
      const r = b.getBoundingClientRect();
      if (!target && mid < r.top + r.height / 2) target = b;
    }
    if (target) target.classList.add("drop-before");
  };
  let raf = 0;
  const tick = () => {
    if (y < 90) window.scrollBy(0, -10);
    else if (y > window.innerHeight - 90) window.scrollBy(0, 10);
    update();
    raf = requestAnimationFrame(tick);
  };
  const move = (e) => { y = e.clientY; };
  const up = () => {
    cancelAnimationFrame(raf);
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", up);
    block.classList.remove("dragging");
    block.style.transform = "";
    for (const b of others()) b.classList.remove("drop-before");
    const anchor = target || box.querySelector(":scope > .btn");
    box.insertBefore(block, anchor);
    saveSeriesOrder([...box.querySelectorAll(".series-block")].map((b) => b.dataset.name));
    renderHomeSeries();
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
  raf = requestAnimationFrame(tick);
}

// Bände in einer Reihe tauschen: Cover gedrückt halten, auf einen anderen Platz (Buch oder Platzhalter) ziehen und loslassen
// Reihen-Seite: eigene (false) oder die der Freundin (true, nur ansehen)
let seriesFriendView = false;
let friendSeriesLib = [];
let coverDragActive = false;
let coverDragEndedAt = 0;
const coverDragJustEnded = () => Date.now() - coverDragEndedAt < 400;
document.addEventListener("touchmove", (e) => { if (coverDragActive) e.preventDefault(); }, { passive: false });

function attachCoverDrag(tile, wrap, book, name, vol) {
  tile.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    const sx = ev.clientX, sy = ev.clientY;
    let x = sx, y = sy, timer = 0, ghost = null, target = null, raf = 0;
    const strip = wrap.parentElement;
    const cleanup = () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
    };
    const pick = () => {
      const t = document.elementFromPoint(x, y);
      const w = t && t.closest ? t.closest(".series-item[data-vol]") : null;
      return w && w.parentElement === strip && w !== wrap ? w : null;
    };
    const tick = () => {
      if (!ghost) return;
      ghost.style.left = x - 30 + "px";
      ghost.style.top = y - 45 + "px";
      const r = strip.getBoundingClientRect();
      if (x < r.left + 40) strip.scrollLeft -= 8;
      else if (x > r.right - 40) strip.scrollLeft += 8;
      const t = pick();
      if (t !== target) {
        if (target) target.classList.remove("drop-target");
        target = t;
        if (target) target.classList.add("drop-target");
      }
      raf = requestAnimationFrame(tick);
    };
    const move = (e) => {
      x = e.clientX; y = e.clientY;
      if (!ghost && Math.hypot(x - sx, y - sy) > 10) cleanup(); // normales Wischen: kein Ziehen
    };
    const up = async () => {
      const wasDrag = !!ghost;
      const tgt = target;
      cleanup();
      if (!wasDrag) return;
      coverDragActive = false;
      coverDragEndedAt = Date.now();
      ghost.remove();
      wrap.classList.remove("drag-src");
      if (tgt) tgt.classList.remove("drop-target");
      if (!tgt) return;
      const tv = Number(tgt.dataset.vol);
      const other = (seriesGroups().get(name) || []).find((b) => b.id !== book.id && (volumeOf(b) === 0 ? 0.1 : volumeOf(b)) === tv);
      const e1 = await sb.from("library_entries").update({ volume: String(tv) }).eq("user_id", me.id).eq("book_id", book.id);
      if (!e1.error && other) await sb.from("library_entries").update({ volume: String(vol) }).eq("user_id", me.id).eq("book_id", other.id);
      await reloadMyLibrary();
      renderLibrary();
      renderHome();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    timer = setTimeout(() => {
      coverDragActive = true;
      ghost = el("div", { className: "cover-ghost" }, coverElement(book));
      document.body.append(ghost);
      wrap.classList.add("drag-src");
      if (navigator.vibrate) navigator.vibrate(12);
      raf = requestAnimationFrame(tick);
    }, 380);
  });
}

// Gewählte Sprache je Reihe (auf dem Gerät gemerkt)
function seriesLangPick(name, hasDe) {
  let saved = "";
  try {
    saved = (JSON.parse(localStorage.getItem("coread-series-lang") || "{}") || {})[name] || "";
  } catch (e) {}
  return saved === "de" || saved === "en" ? saved : hasDe ? "de" : "en";
}

function langChips(name, current) {
  const box = el("div", { className: "series-langs" });
  for (const [code, label] of [["de", "Deutsch"], ["en", "Englisch"]]) {
    const chip = el("button", { className: "chip toggle" + (code === current ? " on" : ""), type: "button" }, label);
    chip.onclick = () => {
      try {
        const all = JSON.parse(localStorage.getItem("coread-series-lang") || "{}") || {};
        all[name] = code;
        localStorage.setItem("coread-series-lang", JSON.stringify(all));
      } catch (e) {}
      renderSeriesPage();
    };
    box.append(chip);
  }
  return box;
}

// Ganze Reihe der Freundin für mich übernehmen: Bücher kommen ungelesen (ohne Status, nicht auf "Merkliste") in meine Reihe
// Eigener Bestätigungsdialog (statt des blauen iOS-Systemdialogs)
function askConfirm(text) {
  return new Promise((resolve) => {
    const done = (v) => { ov.remove(); resolve(v); };
    const no = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
    const yes = el("button", { className: "btn", type: "button" }, "OK");
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    const ov = el("div", { className: "confirm-ov" }, el("div", { className: "confirm-box", role: "alertdialog" }, el("p", {}, text), el("div", { className: "confirm-actions" }, no, yes)));
    ov.addEventListener("click", (ev) => { if (ev.target === ov) done(false); });
    // Offene <dialog>s liegen im Top-Layer: der Dialog muss dort hinein
    (document.querySelector("dialog[open]") || document.body).appendChild(ov);
    yes.focus();
  });
}

async function copySeriesToMe(name, friendBooks, btn) {
  const books = friendBooks.filter((b) => !(b.entry && b.entry.thea));
  if (!books.length) return;
  if (!(await askConfirm(`„${name}“ mit ${books.length} ${books.length === 1 ? "Buch" : "Büchern"} zu dir kopieren? Die Bücher erscheinen ungelesen in deiner Reihe. Status und Bewertung werden nicht übernommen.`))) return;
  const icon = btn.innerHTML;
  btn.disabled = true;
  btn.style.opacity = "0.5";
  const total = Math.max(0, ...books.map((b) => (b.entry && b.entry.seriesTotal) || 0)) || null;
  const ex = seriesExtrasOf(name, friendSeriesLib);
  try {
    for (const b of books) {
      const vol = volumeOf(b);
      const volume = vol == null ? null : String(vol);
      const mine = myLibrary.find((m) => m.id === b.id) || myKids.find((m) => m.id === b.id);
      if (mine) {
        const upd = { series: name, series_total: total, series_prequels: ex.prequels || null, series_bonus: ex.bonus || null };
        if (volume) upd.volume = volume;
        const { error } = await sb.from("library_entries").update(upd).eq("user_id", me.id).eq("book_id", b.id);
        if (error) throw error;
      } else {
        const base = { ...b, title: b.originalTitle || b.title, cover: b.originalCover || b.cover, description: b.originalDescription != null ? b.originalDescription : b.description };
        delete base.entry;
        delete base.originalTitle;
        delete base.originalCover;
        delete base.originalDescription;
        await saveEntry(base, { status: null, owned: false, startedAt: null, finishedAt: null, progress: null, rating: null, series: name, volume, seriesTotal: total, seriesPrequels: ex.prequels || null, seriesBonus: ex.bonus || null });
      }
    }
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
    btn.style.opacity = "";
    btn.textContent = "✓";
  } catch (err) {
    btn.innerHTML = icon;
    btn.style.opacity = "";
    btn.disabled = false;
    alert("Kopieren hat nicht geklappt: " + (err.message || err));
  }
}

function renderSeriesPage() {
  const box = $("series-page");
  if (!box) return;
  const ro = seriesFriendView; // Reihen der Freundin: nur ansehen
  const lib = ro ? friendSeriesLib : myLibrary;
  const groups = seriesGroups(lib);
  $("series-title").textContent = ro ? `${friendNick || (friend && friend.display_name) || "Freundin"}s Reihen` : "Reihen";
  const addNew = el("button", { className: "btn", type: "button" }, "+ Neue Reihe");
  addNew.onclick = newSeriesDialog;
  if (!groups.size) {
    box.replaceChildren(...(ro ? [] : [addNew]), el("p", { className: "meta" }, ro ? "Noch keine Reihen." : "Noch keine Reihen. Lege eine an oder lass sie unter Einstellungen > Romanreihen suchen."));
    return;
  }
  const blocks = orderedSeries(groups, ro ? (friend && Array.isArray(friend.series_order) ? friend.series_order : []) : undefined)
    .map(([name, allBooks]) => {
      // Gibt es die Reihe auf Deutsch und Englisch, wechselt ein Chip zwischen den Sprachen
      const hasDe = allBooks.some((b) => bookLang(b) === "de");
      const hasEn = allBooks.some((b) => bookLang(b) === "en");
      const bilingual = hasDe && hasEn;
      const selLang = seriesLangPick(name, hasDe);
      const books = bilingual ? allBooks.filter((b) => { const l = bookLang(b); return l === selLang || (l !== "de" && l !== "en"); }) : allBooks;
      const sorted = sortBooks(books, "series");
      const nv = (b) => { const v = volumeOf(b); return v === 0 ? 0.1 : v; }; // altes "Prequel" (0) = Prequel 1
      const regular = books.map(nv).filter((v) => v != null && v >= 1 && v < 100);
      const maxVol = Math.max(0, ...regular);
      const total = Math.max(maxVol, ...books.map((b) => (b.entry && b.entry.seriesTotal) || 0));
      const ex = seriesExtrasOf(name, lib);
      const nPre = Math.max(ex.prequels || 0, ...books.map(nv).filter((v) => v != null && v > 0 && v < 1).map((v) => Math.round(v * 10)), 0);
      const nBonus = Math.max(ex.bonus || 0, ...books.map(nv).filter((v) => v != null && v >= 100).map((v) => v - 100), 0);
      const read = books.filter((b) => b.entry.status === "read").length;
      const slots = [];
      const byVol = new Map();
      for (const b of sorted) {
        const v = nv(b);
        if (v != null && !byVol.has(v)) byVol.set(v, b);
        else slots.push({ book: b, vol: v });
      }
      const numbered = [];
      for (const [v, b] of byVol) numbered.push({ book: b, vol: v });
      for (let v = 1; v <= total; v++) if (!byVol.has(v)) numbered.push({ book: null, vol: v });
      for (let p = 1; p <= nPre; p++) if (!byVol.has(p / 10)) numbered.push({ book: null, vol: p / 10 });
      for (let k = 1; k <= nBonus; k++) if (!byVol.has(100 + k)) numbered.push({ book: null, vol: 100 + k });
      numbered.sort((a, c) => a.vol - c.vol);
      const allCount = total + nPre + nBonus;
      const items = [...numbered, ...slots];
      const covers = items.map((it) => {
        const wrap = el("div", { className: "series-item" });
        if (it.vol != null) wrap.dataset.vol = String(it.vol);
        let tile;
        if (it.book) {
          tile = el("button", { className: "genre-cover" + (it.book.entry.status === "read" ? "" : " dim"), type: "button", title: it.book.title }, coverElement(it.book));
          tile.onclick = () => { if (!coverDragJustEnded()) showDetail(it.book, ro); };
          if (!ro) attachCoverDrag(tile, wrap, it.book, name, it.vol);
        } else {
          tile = el(ro ? "div" : "button", { className: "genre-cover ghost", type: "button", title: "Buch aus der Bibliothek wählen" }, volLabel(it.vol));
          if (!ro) tile.onclick = () => pickForSeries(name, it.vol, null);
        }
        wrap.append(tile, el("div", { className: "meta series-cap" }, it.vol != null ? volLabel(it.vol) : ""));
        return wrap;
      });
      const used = new Set(books.map(volumeOf).filter((v) => v != null));
      let nextVol = 1;
      while (used.has(nextVol)) nextVol++;
      const plus = el("button", { className: "shelf-add", type: "button" }, "+");
      plus.setAttribute("aria-label", `Buch zu „${name}“ hinzufügen`);
      plus.onclick = () => {
        pickForSeries(name, nextVol, null, null);
      };
      const editBtn = el("button", { className: "shelf-add series-edit-btn", type: "button", title: "Reihe bearbeiten" });
      editBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14 7l3 3"/></svg>';
      editBtn.setAttribute("aria-label", `Reihe „${name}“ bearbeiten`);
      editBtn.onclick = () => editSeriesDialog(name);
      const COPY_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
      const copyBtn = el("button", { className: "shelf-add series-copy", type: "button", title: "Reihe zu mir kopieren" });
      copyBtn.innerHTML = COPY_ICON;
      copyBtn.setAttribute("aria-label", `Reihe „${name}“ zu mir kopieren`);
      copyBtn.onclick = () => copySeriesToMe(name, allBooks, copyBtn);
      const complete = books.every((b) => b.entry.status === "read") && numbered.every((it) => it.book);
      const grip = el("button", { className: "series-grip", type: "button", title: "Zum Verschieben gedrückt halten und ziehen" }, "⋮⋮");
      grip.setAttribute("aria-label", `Reihe „${name}“ verschieben`);
      const nameEl = el("strong", {}, name);
      if (complete) nameEl.append(el("span", { className: "series-done", title: "Komplett gelesen" }, " ✓"));
      const block = el(
        "div",
        { className: "series-block" },
        el("div", { className: "series-head" }, el("div", { className: "series-title" }, nameEl, el("div", { className: "meta" }, allCount ? `${read} von ${Math.max(allCount, books.length)} gelesen` : `${read} von ${books.length} gelesen`)), ...(bilingual ? [langChips(name, selLang)] : []), ...(ro ? [copyBtn] : [editBtn, plus, grip])),
        el("div", { className: "genre-covers" }, ...covers)
      );
      block.dataset.name = name;
      if (!ro) grip.onpointerdown = (ev) => startSeriesDrag(ev, block, box);
      return block;
    });
  box.replaceChildren(...blocks, ...(ro ? [] : [addNew]));
}

// Merkliste als eigene Unterseite (Suchleiste, keine Listen-Chips)
let wantFriendView = false;
let wantQuery = "";
let wantSort = "added";
let wantFriendBooks = [];
function renderWantPage() {
  const ro = wantFriendView;
  $("want-title").textContent = ro ? `${friendNick}s Merkliste` : "Merkliste";
  $("want-add").hidden = ro;
  if ($("want-search").value !== wantQuery) $("want-search").value = wantQuery;
  if ($("want-sort").value !== wantSort) $("want-sort").value = wantSort;
  const all = ro ? wantFriendBooks : myLibrary.filter(wantTest());
  const shown = sortBooks(all.filter((b) => matchesQuery(b, wantQuery)), wantSort);
  const searching = normalize(wantQuery).trim() !== "";
  $("want-status").textContent = shown.length
    ? searching ? `${shown.length} Treffer` : `${all.length} ${all.length === 1 ? "Buch" : "Bücher"}`
    : searching ? "Keine Treffer in der Merkliste." : "Noch nichts auf der Merkliste.";
  renderGrid($("want-grid"), shown, ro, "want");
}
// 2 oder 3 Bücher pro Reihe (pro Gerät und Liste gemerkt)
function setupCols(gridId, prefix, key) {
  const apply = (n, save) => {
    $(gridId).classList.toggle("cols3", n === 3);
    $(prefix + "-cols2").setAttribute("aria-pressed", String(n !== 3));
    $(prefix + "-cols3").setAttribute("aria-pressed", String(n === 3));
    if (save) { try { localStorage.setItem(key, String(n)); } catch (err) {} }
  };
  try { apply(localStorage.getItem(key) === "3" ? 3 : 2, false); } catch (err) {}
  $(prefix + "-cols2").onclick = () => apply(2, true);
  $(prefix + "-cols3").onclick = () => apply(3, true);
}
setupCols("want-grid", "want", "wantCols");
setupCols("library", "lib", "libCols");
$("want-back").onclick = () => showTab(wantFriendView ? "friend" : "home");
$("want-sort").onchange = () => {
  wantSort = $("want-sort").value;
  renderWantPage();
};
$("want-search").oninput = () => {
  wantQuery = $("want-search").value;
  renderWantPage();
};
$("want-add").onclick = () => {
  sheetFrom = "want";
  $("add-sheet").showModal();
};

function renderHomeWant() {
  if (!$("view-want").hidden) renderWantPage();
  const box = $("home-genres");
  if (!box) return;
  const mine = myLibrary.filter(wantTest());
  box.hidden = false;
  const plus = el("button", { className: "shelf-add", type: "button" }, "+");
  plus.setAttribute("aria-label", "Buch zu „Merkliste“ hinzufügen");
  plus.onclick = () => {
    sheetFrom = "want";
    $("add-sheet").showModal();
  };
  // Titel und Anzahl öffnen die ganze Liste in der Bibliothek (untereinander durchscrollbar)
  const openAll = el("button", { className: "want-open", type: "button" }, el("h3", {}, "Merkliste"), el("span", { className: "meta" }, `${mine.length} ${mine.length === 1 ? "Buch" : "Bücher"} ›`));
  openAll.onclick = () => {
    wantFriendView = false;
    wantQuery = "";
    showTab("want");
  };
  const head = el("div", { className: "shelf-head" }, openAll, plus);
  box.replaceChildren(head, mine.length ? el("div", { className: "genre-covers" }, ...wantCovers(mine, false)) : el("p", { className: "meta" }, "Noch nichts drin. Tippe auf +, um ein Buch als Inspiration zu scannen oder zu suchen."));
}

// Startseite: "Merkliste" – Kopfzeile mit Anzahl und Plus (Scannen oder Suchen), auch wenn die Liste noch leer ist
let seriesTarget = null; // Reihe und Band, wenn über das Plus einer Reihe hinzugefügt wird
let sheetFrom = "want"; // Ziel des Plus-Menüs: "want" (Startseite) oder "thea" (Theas Bücherregal)
function homeAddMenu(scan) {
  addKind = null;
  addFrom = sheetFrom;
  $("add-sheet").close();
  $("import-open").hidden = true;
  $("add-title").textContent = sheetFrom === "thea" ? "Buch hinzufügen: Theas Bücherregal" : sheetFrom === "series" && seriesTarget ? `Buch hinzufügen: ${seriesTarget.name}` : "Buch hinzufügen: Merkliste";
  $("add-query").value = "";
  $("add-status").textContent = "";
  $("add-results").replaceChildren();
  $("add-dialog").showModal();
  if (scan) startScan();
  else $("add-query").focus();
}
$("add-sheet-scan").onclick = () => homeAddMenu(true);
$("add-sheet-search").onclick = () => homeAddMenu(false);
$("add-sheet-cancel").onclick = () => $("add-sheet").close();

// ---------- Persönliche Notizen (nur für mich, auch die Freundin sieht sie nicht) ----------
function notesSection(book) {
  const box = el("div", { className: "field notes-box" });
  const list = el("div", { className: "notes-list" });
  const page = el("input", { type: "number", min: "1", inputMode: "numeric", placeholder: "Seite", className: "notes-page" });
  const area = el("textarea", { rows: 3, maxLength: 5000, placeholder: "Gedanken, Zitate, Figuren, Stimmung …" });
  const add = el("button", { className: "btn secondary", type: "button" }, "Speichern");
  const msg = el("p", { role: "status", className: "meta" });
  // Zitate: Notizen in Anführungszeichen werden gesondert hervorgehoben
  const isQuote = (t) => /^\s*[„"“»«‚‘][\s\S]+[“”"«»’]\s*$/.test(t || "");
  const quoteBtn = el("button", { className: "btn secondary notes-quote-btn", type: "button", title: "Als Zitat markieren" }, "„ “ Zitat");
  quoteBtn.onclick = () => {
    const t = area.value.trim();
    area.value = !t ? "„“" : isQuote(t) ? t.slice(1, -1).trim() : `„${t}“`;
    area.focus();
    if (!t) area.setSelectionRange(1, 1);
  };
  // Kein Überziehen (Gummiband): am oberen und unteren Rand der Liste bleibt alles stehen
  let touchY = 0;
  list.addEventListener("touchstart", (ev) => (touchY = ev.touches[0].clientY), { passive: true });
  list.addEventListener(
    "touchmove",
    (ev) => {
      const dy = ev.touches[0].clientY - touchY;
      const atTop = list.scrollTop <= 0;
      const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
      if ((atTop && dy > 0) || (atBottom && dy < 0) || list.scrollHeight <= list.clientHeight) ev.preventDefault();
    },
    { passive: false }
  );
  let notes = [];
  const fmt = (iso) => new Date(iso).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const newBtn = el("button", { className: "btn secondary notes-new", type: "button", hidden: true }, "Neue Notiz");
  const composer = el("div", { className: "notes-composer", hidden: true }, area, el("div", { className: "notes-row" }, page, quoteBtn, add));
  // Mit Notizen: Liste zuerst, Schreibfeld erst nach "Neue Notiz". Ohne Notizen: Schreibfeld gleich offen.
  const layout = (open) => {
    composer.hidden = notes.length > 0 && !open;
    newBtn.hidden = !notes.length || open;
  };
  const openNew = () => {
    layout(true);
    area.focus();
  };
  newBtn.onclick = openNew;
  const draw = () => {
    newBtn.textContent = "Neue Notiz";
    newBtn.onclick = openNew;
    layout(false);
    if (!notes.length) {
      list.replaceChildren();
      return;
    }
    list.replaceChildren(
      ...notes.map((n) => {
        const quote = isQuote(n.body);
        const body = el("p", { className: "note-body" + (quote ? " note-quote" : "") }, n.body);
        const head = el("div", { className: "note-head meta" }, (quote ? "❝ Zitat · " : "") + fmt(n.created_at) + (n.page ? ` · S. ${n.page}` : ""));
        const iconBtn = (label, svg) => {
          const b = el("button", { className: "note-icon", type: "button" });
          b.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg}</svg>`;
          b.setAttribute("aria-label", label);
          b.title = label;
          return b;
        };
        const edit = iconBtn("Bearbeiten", '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14 7l3 3"/>');
        const del = iconBtn("Löschen", '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>');
        const toColl = iconBtn("Zitat zur Sammlung hinzufügen", '<path d="M10 8H6.5A2.5 2.5 0 0 0 4 10.5V14a2 2 0 0 0 2 2h2.5v1.5L6 20"/><path d="M20 8h-3.5A2.5 2.5 0 0 0 14 10.5V14a2 2 0 0 0 2 2h2.5v1.5L16 20"/>');
        toColl.onclick = () => openQuoteDialog(null, { body: n.body, title: book.title, author: (book.authors || [])[0] || "", page: n.page, book_id: book.id });
        edit.onclick = () => {
          const ta = el("textarea", { rows: 4, maxLength: 5000 });
          ta.value = n.body;
          // Übernehmen direkt unter dem bearbeiteten Kommentar
          const ok = el("button", { className: "btn secondary note-ok", type: "button" }, "Übernehmen");
          edit.onclick = () => draw(); // Stift erneut: abbrechen
          ok.onclick = async () => {
            const text = ta.value.trim();
            if (!text) return;
            const { error } = await sb.from("book_notes").update({ body: text, updated_at: new Date().toISOString() }).eq("id", n.id);
            if (error) { msg.textContent = "Änderung hat nicht geklappt: " + error.message; return; }
            n.body = text;
            draw();
          };
          body.replaceWith(ta);
          ta.after(ok);
          ta.focus();
        };
        del.onclick = async () => {
          if (!(await askConfirm("Diese Notiz löschen?"))) return;
          const { error } = await sb.from("book_notes").delete().eq("id", n.id);
          if (error) { msg.textContent = "Löschen hat nicht geklappt: " + error.message; return; }
          notes = notes.filter((x) => x.id !== n.id);
          draw();
        };
        return el("div", { className: "note-item" }, el("div", { className: "note-top" }, head, el("div", { className: "note-actions" }, toColl, edit, del)), body);
      })
    );
  };
  add.onclick = async () => {
    const text = area.value.trim();
    if (!text) { msg.textContent = "Schreib erst etwas hinein."; return; }
    add.disabled = true;
    const row = { user_id: me.id, book_id: book.id, body: text, page: page.value !== "" ? Math.max(1, Math.round(Number(page.value))) : null };
    const { data, error } = await sb.from("book_notes").insert(row).select("id, page, body, created_at").single();
    add.disabled = false;
    if (error) { msg.textContent = "Speichern hat nicht geklappt: " + error.message; return; }
    notes.unshift(data);
    area.value = "";
    page.value = "";
    msg.textContent = "";
    draw();
  };
  box.append(list, newBtn, composer, msg);
  sb.from("book_notes").select("id, page, body, created_at").eq("user_id", me.id).eq("book_id", book.id).order("created_at", { ascending: false }).then(({ data, error }) => {
    if (error) {
      list.replaceChildren();
      msg.textContent = "Notizen sind noch nicht eingerichtet (Migration 042 fehlt).";
      return;
    }
    notes = data || [];
    draw();
  });
  return box;
}

// Fehlende Beschreibung nachladen: Google Books (ISBN, dann Titel und Autor:in), danach Open Library.
// Gefundene Texte werden pro Gerät gemerkt. Shops wie Thalia lassen Abrufe aus der App nicht zu.
const DESC_CACHE_KEY = "coread-desc-cache2";
// Sprache eines Textes grob erkennen (Häufigkeit typischer Wörter), damit keine fremdsprachige Beschreibung erscheint
const LANG_WORDS = {
  de: ["der", "die", "das", "und", "ist", "ein", "eine", "nicht", "mit", "den", "von", "sie", "zu", "auf", "für", "sich", "dem", "des", "wird", "ihr", "als", "auch", "im", "er", "aber"],
  en: ["the", "and", "of", "to", "in", "is", "her", "his", "that", "with", "for", "as", "she", "he", "it", "on", "by", "from", "are", "will", "their", "when", "who", "this", "but"],
  es: ["el", "la", "los", "las", "de", "y", "que", "en", "un", "una", "con", "por", "para", "su", "se", "del", "al", "es", "más", "como", "pero", "sus", "le", "lo", "este"],
  fr: ["le", "la", "les", "des", "et", "est", "un", "une", "du", "en", "que", "qui", "dans", "pour", "pas", "sur", "au", "avec", "son", "ses", "elle", "il", "mais", "ce", "plus"],
};
function textLang(text) {
  const words = String(text || "").toLowerCase().match(/[a-zäöüßáéíóúñàèçêâîôû]+/g) || [];
  if (words.length < 8) return "";
  let best = "", bestScore = 0;
  for (const [lang, list] of Object.entries(LANG_WORDS)) {
    const set = new Set(list);
    const score = words.filter((w) => set.has(w)).length / words.length;
    if (score > bestScore) { best = lang; bestScore = score; }
  }
  return bestScore >= 0.08 ? best : "";
}
const descMissing = new Set();
function descCacheGet(id) {
  try { return (JSON.parse(localStorage.getItem(DESC_CACHE_KEY) || "{}") || {})[id] || ""; } catch (e) { return ""; }
}
try { localStorage.removeItem("coread-desc-cache"); } catch (e) {}
function descCacheSet(id, text) {
  try {
    const c = JSON.parse(localStorage.getItem(DESC_CACHE_KEY) || "{}") || {};
    c[id] = text;
    const ks = Object.keys(c);
    if (ks.length > 150) for (const k of ks.slice(0, ks.length - 150)) delete c[k];
    localStorage.setItem(DESC_CACHE_KEY, JSON.stringify(c));
  } catch (e) {}
}
// Klappentext aufräumen: Sätze über die Autorin oder den Autor, Pressestimmen, Preise und Verfilmungen entfernen,
// damit nur die Handlung bleibt. Bleibt zu wenig übrig, gilt der Originaltext.
const DESC_HARD = /pressestimm|kirkus|süddeutsche|vorbestell|pre-?order|sonderausgabe|limitierte|farbschnitt|special edition|booktok|tiktok|über die autorin|über den autor/i;
const DESC_SOFT = /bestseller|best-seller|new york times|sunday times|goodreads|lovelybooks|verfilm|netflix|serie (bei|auf) |preisträger|gewinner des/i;
const DESC_BIO = /lebt (mit|in|heute|zusammen)|geboren|verheiratet|mutter (von|dreier|zweier)|vater (von|dreier|zweier)|professor|studierte|arbeitete|schreibt (seit|bereits)|autorin|autor\b|erfolg|leser|debüt|ausgezeichnet|preis\b|preis(e|en) |roman\b/i;
const DESC_BIO_NONAME = /ihr (erster|zweiter|neuer|neuester) roman|sein (erster|zweiter|neuer|neuester) roman|ihr debüt|sein debüt|international(er|en)? (erfolg|durchbruch)|gigantisch(en)? erfolg|welterfolg|millionen (von )?(lesern|leserinnen|exemplare)/i;
// Sätze, die sich auf den vorherigen beziehen ("Zwar hat sie …", "Außerdem …", "Sie …")
const DESC_DEPENDENT = /^(zwar|doch|aber|au(ß|ss)erdem|sie|er|es|dort|dabei|denn|und|auch|dies|diese[rsmn]?|dann|nun|jetzt|seitdem|dafür|deshalb|daher|ihr|ihre|ihren|sein|seine|seinen)\b/i;
function cleanDescription(text, authors) {
  try {
    const raw = String(text || "").replace(/\s+/g, " ").trim();
    if (!raw) return raw;
    const names = (authors || []).flatMap((a) => { const p = String(a).split(/\s+/).filter((x) => x.length > 2); return p.length ? [String(a).toLowerCase(), p[p.length - 1].toLowerCase()] : []; });
    // Titelzeilen in Großbuchstaben ("SCHICKSAL UND GERECHTIGKEIT") entfallen
    const prepared = raw.replace(/\b[A-ZÄÖÜ]{3,}(?:\s+[A-ZÄÖÜ]{2,}){1,7}\b/g, ". ");
    const sentences = prepared.split(/(?<=[.!?…])["«»”]?\s+(?=[A-ZÄÖÜ»"„])/).map((x) => x.trim()).filter((x) => x.length >= 3);
    const kept = [];
    let bioChain = false; // Lebenslauf-Absatz: Folgesätze mit „Sie …“ gehören dazu
    sentences.forEach((t, i) => {
      const low = t.toLowerCase();
      const next = sentences[i + 1] || "";
      const dependentNext = DESC_DEPENDENT.test(next);
      let drop = false, bio = false;
      if (DESC_HARD.test(t)) drop = true;
      else if (i > 0) {
        if (DESC_SOFT.test(t) && !dependentNext) drop = true;
        else if (names.some((n) => low.includes(n)) && DESC_BIO.test(t)) { drop = true; bio = true; }
        else if (DESC_BIO_NONAME.test(t)) { drop = true; bio = true; }
        else if (/^[»"„].*[«"“]\s*[–—-]?\s*\p{Lu}/u.test(t) && t.length < 260) drop = true; // Zitat mit Quellenangabe
        else if (bioChain && DESC_DEPENDENT.test(t) && DESC_BIO.test(t)) { drop = true; bio = true; }
      }
      bioChain = bio;
      if (!drop) kept.push(t);
    });
    const out = kept.join(" ").replace(/\s*\.\s*\.(?!\.)/g, ".").trim();
    // beginnt der Rest mit einem Bezugswort ("Zwar hat sie …"), fehlt der Einstieg: dann lieber den Originaltext
    if (kept.length && kept[0] !== sentences[0] && DESC_DEPENDENT.test(kept[0])) return raw;
    return out.length >= 80 && out.length >= raw.length * 0.25 ? out : raw;
  } catch (e) { return String(text || ""); }
}

async function findDescription(book) {
  const cached = descCacheGet(book.id);
  if (cached) return cached;
  if (descMissing.has(book.id)) return "";
  const lang = String((bookLang({ ...book, entry: null, description: "" }) || "de")).slice(0, 2);
  // nur Beschreibungen in der Sprache des Buchs; ist die Sprache nicht sicher erkennbar, wird sie nicht genommen
  const good = (t) => { const x = plainText(t).trim(); return x.length >= 60 && textLang(x) === lang ? x : ""; };
  const google = async (q, restrict, check) => {
    try {
      const p = new URLSearchParams({ q, maxResults: "10", printType: "books" });
      if (restrict) p.set("langRestrict", restrict);
      if (typeof GOOGLE_BOOKS_KEY !== "undefined" && GOOGLE_BOOKS_KEY) p.set("key", GOOGLE_BOOKS_KEY);
      const res = await fetch(`${GOOGLE_BOOKS_URL}?${p}`);
      if (!res.ok) return "";
      const j = await res.json();
      for (const it of j.items || []) {
        const v = it.volumeInfo || {};
        if (check && !check(v)) continue;
        const d = good(v.description);
        if (d) return d;
      }
    } catch (e) {}
    return "";
  };
  const sameTitle = (v) => nameScore(book.title, v.title || "") >= 0.7;
  const author = (book.authors || [])[0] || "";
  let text = "";
  if (book.isbn) text = await google(`isbn:${book.isbn}`);
  if (!text) text = await google(`intitle:"${book.title}"${author ? ` inauthor:"${author}"` : ""}`, lang, sameTitle);
  if (!text && book.isbn) {
    // Open Library: Ausgabe über die ISBN, Beschreibung steht meist beim Werk
    try {
      const ed = await fetch(`https://openlibrary.org/isbn/${book.isbn}.json`);
      if (ed.ok) {
        const e = await ed.json();
        text = good(typeof e.description === "string" ? e.description : e.description && e.description.value);
        const wk = e.works && e.works[0] && e.works[0].key;
        if (!text && wk) {
          const w = await (await fetch(`https://openlibrary.org${wk}.json`)).json();
          text = good(typeof w.description === "string" ? w.description : w.description && w.description.value);
        }
      }
    } catch (e) {}
  }
  if (!text) text = await google(`intitle:"${book.title}"${author ? ` inauthor:"${author}"` : ""}`, "", sameTitle);
  if (!text && book.isbn) text = await google(`isbn:${book.isbn}`, lang);
  if (text) descCacheSet(book.id, text);
  else descMissing.add(book.id);
  return text;
}

function showDetail(book, readOnly = false, preset = null, edit = false, suggest = false, gift = false) {
  // Sprache im Steckbrief: zeigt die (ggf. korrigierte) Sprache, ändert sich live mit der Auswahl
  const bandFact = el("div", {});
  const showBandFact = (v) => {
    bandFact.textContent = v ? (String(v) === "0" ? "Prequel" : `Band: ${v}`) : "";
    bandFact.hidden = !v;
  };
  const langFact = el("div", {});
  const showLangFact = (code) => {
    const name = LANG_NAMES[code] || "";
    langFact.textContent = name ? `Sprache: ${name}` : "";
    langFact.hidden = !name;
  };
  // Falls das Buch schon in meiner Bibliothek ist, den gespeicherten Stand zeigen
  const mine = myLibrary.find((b) => b.id === book.id) || myKids.find((b) => b.id === book.id);
  const entry = readOnly ? book.entry : mine && mine.entry;
  // Eigenes Cover der Bibliothek zeigen, auch wenn das Buch aus der Suche kommt
  if (!readOnly && mine) book = { ...book, cover: mine.cover, originalCover: mine.originalCover, title: mine.title, originalTitle: mine.originalTitle, description: mine.description, originalDescription: mine.originalDescription };
  let customCover = entry ? entry.customCover || null : null;
  const coverSlot = el("div", { className: "cover-slot" }, coverElement(book));
  showLangFact(bookLang({ ...book, entry }));
  showBandFact((entry && entry.volume) || splitVolume(book).volume);

  const top = el(
    "div",
    { className: "detail-top" },
    coverSlot,
    el(
      "div",
      {},
      el("h2", {}, book.title),
      el("div", { className: "author" }, book.authors.join(", ")),
      el(
        "div",
        { className: "facts" },
        ...[
          bandFact,
          fact("Verlag", book.publisher),
          fact("Erschienen", book.publishedDate),
          fact("Seiten", book.pages),
          langFact,
          suggest && !entry ? null : fact("Genre", entry && entry.genres && entry.genres.length ? entry.genres.join(", ") : book.categories.join(", ")),
          readOnly && (gift || (entry && entry.status === "read")) ? null : !readOnly && !edit && entry && entry.status === "want" && !entry.owned && !entry.thea ? null : fact("ISBN", book.isbn),
        ].filter(Boolean)
      )
    )
  );

  // Beschreibungen von Google können HTML enthalten – wir zeigen nur reinen Text.
  const description = el("p", { className: "description" });
  // Gespeicherte Beschreibung in falscher Sprache (z. B. englischer Werbetext) zählt als fehlend und wird neu gesucht
  const curDesc = plainText(book.description).trim();
  const bkLang = String(bookLang({ ...book, entry, description: "" }) || "").slice(0, 2);
  const guessed = curDesc ? textLang(curDesc) : "";
  const wrongLang = !!curDesc && !(entry && entry.customDescription) && !!bkLang && !!guessed && guessed !== bkLang;
  const hasDesc = !!curDesc && !wrongLang;
  // Anzeige: aufgeräumter Text (nur Handlung); „Originaltext“ zeigt den vollen Klappentext
  let fullDesc = hasDesc ? curDesc : descCacheGet(book.id) || "";
  let cleanedOn = true;
  let searching = !hasDesc && !descCacheGet(book.id) && !descMissing.has(book.id);
  // Keine Beschreibung gefunden: Link zur Thalia-Suche (über die ISBN), Text kann dann über den Stift selbst eingetragen werden
  const thaliaLink = el("a", { className: "link-btn desc-thalia", href: `https://www.thalia.de/suche?sq=${encodeURIComponent(book.isbn || `${book.title} ${(book.authors || [])[0] || ""}`)}`, target: "_blank", rel: "noopener", hidden: true }, "Beschreibung bei Thalia suchen");
  const origToggle = el("button", { className: "link-btn desc-orig", type: "button", hidden: true }, "Originaltext anzeigen");
  const showDesc = () => {
    thaliaLink.hidden = readOnly || suggest || !!fullDesc || searching;
    if (!fullDesc) { description.textContent = "Keine Beschreibung vorhanden."; origToggle.hidden = true; return; }
    const cl = cleanDescription(fullDesc, book.authors);
    description.textContent = cleanedOn ? cl : fullDesc;
    origToggle.hidden = cl === fullDesc.replace(/\s+/g, " ").trim();
    origToggle.textContent = cleanedOn ? "Originaltext anzeigen" : "Nur Handlung anzeigen";
    description.dispatchEvent(new Event("descfilled"));
  };
  origToggle.onclick = () => { cleanedOn = !cleanedOn; showDesc(); };
  showDesc();
  if (!hasDesc && !descCacheGet(book.id) && !descMissing.has(book.id)) {
    description.textContent = "Beschreibung wird gesucht …";
    findDescription(book).then((t) => {
      if (!description.isConnected && !$("detail").open) return;
      fullDesc = t || "";
      searching = false;
      showDesc();
    });
  }

  const coverTools = el("div", { className: "cover-tools" });
  const descBox = el("div", { className: "desc-box" }, description, origToggle, thaliaLink);
  const content = el("div", { className: "detail" }, top, coverTools, descBox);

  // Beschreibung auf 6 Zeilen kürzen, „Mehr anzeigen“ klappt den Rest auf
  const makeClamped = (lines) => {
    description.classList.add("clamped");
    if (lines === 10) description.classList.add("clamp10");
    descBox.classList.add("has-clamp");
    const moreDesc = el("button", { className: "link-btn desc-more", type: "button", hidden: true }, "Mehr anzeigen");
    moreDesc.onclick = () => {
      const open = description.classList.toggle("clamped") === false;
      moreDesc.textContent = open ? "Weniger anzeigen" : "Mehr anzeigen";
      descBox.classList.toggle("expanded", open);
    };
    descBox.insertBefore(moreDesc, origToggle); // „Mehr anzeigen“ direkt unter dem Text
    const checkMore = () => {
      moreDesc.hidden = description.scrollHeight <= description.clientHeight + 2 && description.classList.contains("clamped");
      descBox.classList.toggle("orig-free", moreDesc.hidden); // passt der Text komplett hin, ist „Originaltext“ gleich erreichbar
    };
    setTimeout(checkMore, 80);
    description.addEventListener("descfilled", checkMore);
  };
  if (suggest && !entry) {
    // Empfehlung („Das könnte dir auch gefallen“) oder Treffer der Merkliste-Suche: fester Steckbrief mit Beschreibung und einem Knopf
    makeClamped(suggest === "search" ? 10 : undefined);
    const addBtn = el("button", { className: "btn", type: "button" }, "Auf die Merkliste setzen");
    addBtn.onclick = async () => {
      addBtn.disabled = true;
      try {
        await saveEntry(book, { status: "want", owned: false, audiobook: false, startedAt: null, finishedAt: null, progress: null, rating: null, customCover: null });
        await reloadMyLibrary();
        renderHome();
        $("detail").close();
        if (suggest === "search") $("add-dialog").close();
      } catch (err) {
        addBtn.disabled = false;
        addBtn.textContent = "Fehler, nochmal";
      }
    };
    content.append(el("div", { className: "actions" }, addBtn));
  } else if (readOnly) {
    if (gift || (book.entry && book.entry.status === "read")) makeClamped(10);
    else if (book.entry && book.entry.status === "want" && !book.entry.owned) makeClamped();
    // Meinung der anderen: Spoiler erst nach Tipp
    let opinionTabs = null;
    if (book.entry && book.entry.opinion && !gift) {
      const spoil = book.entry.opinionSpoiler === true;
      const txt = el("p", { hidden: spoil }, `„${book.entry.opinion}“`);
      const box = el("div", { className: "short-note opinion-note" });
      if (spoil) {
        const reveal = el("button", { className: "btn secondary small", type: "button" }, "⚠ Achtung Spoiler – Meinung anzeigen");
        reveal.onclick = () => { txt.hidden = !txt.hidden; reveal.textContent = txt.hidden ? "⚠ Achtung Spoiler – Meinung anzeigen" : "Meinung ausblenden"; };
        box.append(reveal);
      }
      box.append(txt);
      // Umschalter: Handlung (Beschreibung und Satz) oder Meinung der anderen
      const fname = friend ? friend.display_name : "";
      const tabPlot = el("button", { className: "dtab on", type: "button" }, "Handlung");
      const tabOpinion = el("button", { className: "dtab", type: "button" }, fname.endsWith("s") ? `${fname}’ Meinung` : `${fname}s Meinung`);
      const tabs = el("div", { className: "detail-tabs", role: "tablist" }, tabPlot, tabOpinion);
      const plotParts = [descBox];
      const setTab = (opinion) => {
        tabPlot.classList.toggle("on", !opinion);
        tabOpinion.classList.toggle("on", opinion);
        for (const p of plotParts) p.hidden = opinion;
        box.hidden = !opinion;
      };
      tabPlot.onclick = () => setTab(false);
      tabOpinion.onclick = () => setTab(true);
      box.hidden = true;
      descBox.before(tabs);
      descBox.after(box);
      opinionTabs = { plotParts, setTab };
    }
    // Satz der anderen direkt unter der Beschreibung
    if (book.entry && book.entry.shortNote) {
      const noteBox = el("div", { className: "short-note" }, el("strong", {}, "Die Geschichte in einem Satz:"), el("p", {}, book.entry.shortNote));
      descBox.after(noteBox);
      if (opinionTabs) opinionTabs.plotParts.push(noteBox);
    }
    const line = entryLine(book, undefined, true);
    const friendRated = book.entry && book.entry.rating ? starNode(Number(book.entry.rating), rateMark(book)) : null;
    if (line || friendRated) content.append(el("p", { className: "meta" }, `${friend ? friend.display_name : ""}: ${line}`, line && friendRated ? " · " : "", friendRated || ""));
    // Buch aus der Bibliothek der anderen auf meine eigenen Listen setzen (mit meinen Werten, nicht ihren)
    const have = myLibrary.some((b) => b.id === book.id) || myKids.some((b) => b.id === book.id);
    const toMine = el("button", { className: "btn", type: "button" }, have ? "In meiner Bibliothek öffnen" : "Zu meinen Listen");
    toMine.onclick = () => {
      const base = { ...book, title: book.originalTitle || book.title, cover: book.originalCover || book.cover, description: book.originalDescription != null ? book.originalDescription : book.description };
      delete base.entry;
      delete base.originalTitle;
      delete base.originalCover;
      delete base.originalDescription;
      showDetail(base, false, PRESETS.want);
    };
    content.append(el("div", { className: "actions" }, toMine));
  } else if (!edit && entry && entry.status === "want" && !entry.owned && !entry.thea) {
    // Buch auf der Merkliste: fester Steckbrief mit allen hinterlegten Daten, Bearbeiten erst über den Stift
    const info = el("div", { className: "fixed-info" });
    const add = (label, value) => { if (value) info.append(el("div", { className: "fixed-row" }, el("span", { className: "meta" }, label), el("span", {}, value))); };
    add("Status", "Merkliste");
    if (entry.series) {
      const vol = entry.volume != null && entry.volume !== "" ? (String(entry.volume) === "0" ? " · Prequel" : ` · Band ${entry.volume}`) : "";
      add("Reihe", entry.series + vol + (entry.seriesTotal ? ` von ${entry.seriesTotal}` : ""));
    }
    const persist = async (patch) => {
      await saveEntry(book, { status: "want", owned: entry.owned, audiobook: entry.audiobook, ebook: entry.ebook, customCover: entry.customCover, startedAt: entry.startedAt, finishedAt: entry.finishedAt, progress: entry.progress, rating: entry.rating, ...patch });
      await reloadMyLibrary();
      renderLibrary();
      renderHome();
      if ($("view-want") && !$("view-want").hidden) renderWantPage();
    };
    const shelfBtn = el("button", { className: "btn secondary small to-shelf-btn", type: "button" }, "Bücherregal hinzufügen");
    shelfBtn.onclick = async () => {
      if (!(await askConfirm("Dieses Buch ins Bücherregal legen? Es wandert in deine Bibliothek auf den Stapel „Ungelesen“ und verlässt die Merkliste."))) return;
      shelfBtn.disabled = true;
      try { await persist({ owned: true }); $("detail").close(); } catch (err) { shelfBtn.disabled = false; shelfBtn.textContent = "Fehler, nochmal"; }
    };
    const afterChange = (id) => {
      const nb = myLibrary.find((x) => x.id === id) || myKids.find((x) => x.id === id);
      if (nb) showDetail(nb, false, preset);
      if ($("view-want") && !$("view-want").hidden) renderWantPage();
    };
    // Cover-Stift mit Menü und Ausgabe-Pfeil wie in der Bibliothek
    const mkItem = (label, act) => { const b = el("button", { className: "cover-menu-item", type: "button" }, label); b.onclick = () => { menu.hidden = true; coverAction(act, book, entry, afterChange); }; return b; };
    const menu = el("div", { className: "cover-menu", hidden: true }, mkItem(book.cover ? "Cover ändern" : "Cover hochladen", "upload"), mkItem("Cover suchen", "find"));
    if (entry.customCover) menu.append(mkItem("Standard-Cover", "reset"));
    const penBtn = el("button", { className: "cover-pen", type: "button", "aria-label": "Cover bearbeiten" });
    penBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14 7l3 3"/></svg>';
    penBtn.onclick = (ev) => { ev.stopPropagation(); menu.hidden = !menu.hidden; };
    document.addEventListener("click", (ev) => { if (!menu.hidden && !menu.contains(ev.target)) menu.hidden = true; });
    coverSlot.classList.add("has-pen");
    coverSlot.append(penBtn, menu);
    const swapBtn = el("button", { className: "facts-swap", type: "button", "aria-label": "Ausgabe wechseln", title: "Ausgabe wechseln" });
    swapBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h14M14 4l4 4-4 4"/><path d="M20 16H6M10 12l-4 4 4 4"/></svg>';
    swapBtn.onclick = (ev) => { ev.stopPropagation(); switchEditionDialog(book, afterChange); };
    
    const readNow = el("button", { className: "btn small", type: "button" }, "Jetzt lesen");
    readNow.onclick = async () => {
      readNow.disabled = true;
      try {
        await persist({ status: "reading", startedAt: ymd(new Date()), finishedAt: null });
        $("detail").close();
        showTab("home");
      } catch (err) { readNow.disabled = false; readNow.textContent = "Fehler, nochmal"; }
    };
    const pen = el("button", { className: "detail-edit", type: "button", title: "Bearbeiten", "aria-label": "Bearbeiten" });
    pen.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/></svg>';
    pen.onclick = () => showDetail(book, false, preset, true);
    // Stift klein neben den Angaben, Beschreibung auf wenige Zeilen gekürzt (mit „Mehr anzeigen“)
    top.lastElementChild.append(el("div", { className: "detail-edit-row" }, pen));
    makeClamped();
    const dropBtn = el("button", { className: "link-btn drop-link", type: "button" }, "Von der Merkliste entfernen");
    dropBtn.onclick = async () => {
      if (!(await askConfirm("Dieses Buch von der Merkliste entfernen?"))) return;
      dropBtn.disabled = true;
      try {
        await removeEntry(book.id);
        await reloadMyLibrary();
        $("detail").close();
        renderLibrary();
        renderHome();
        if ($("view-want") && !$("view-want").hidden) renderWantPage();
      } catch (err) { dropBtn.disabled = false; dropBtn.textContent = "Fehler, nochmal"; }
    };
    content.append(info, el("div", { className: "actions fixed-actions" }, shelfBtn, readNow), el("div", { className: "drop-row" }, dropBtn));
  } else {
    const statusField = selectField(
      "Status",
      "f-status",
      STATUS_CHOICES,
      entry ? statusChoiceOf(entry.status, entry.owned) : preset ? statusChoiceOf(preset.status, preset.owned) : "want"
    );
    const ownedBox = el("input", { id: "f-owned", type: "checkbox", checked: entry ? !!entry.owned : !!(preset && preset.owned) });
    const ownedField = el("label", { className: "check" }, ownedBox, " Bücherregal hinzufügen");
    const audioBox = el("input", { id: "f-audio", type: "checkbox", checked: !!(entry && entry.audiobook) });
    const audioField = el("label", { className: "check" }, audioBox, " Hörbuch");
    const ebookBox = el("input", { id: "f-ebook", type: "checkbox", checked: !!(entry && entry.ebook) });
    const ebookField = el("label", { className: "check" }, ebookBox, " E-Book");
    const startedDate = makeDateField(entry && entry.startedAt);
    const finishedDate = makeDateField(entry && entry.finishedAt);
    const startedField = el("div", { className: "field" }, "Begonnen am", startedDate.root);
    const finishedLabel = el("span", {}, "Beendet am");
    const finishedField = el("div", { className: "field" }, finishedLabel, finishedDate.root);
    const progressLabel = el("span", {}, "Aktuelle Seite");
    const statusSelect = statusField.querySelector("select");
    let theaOn = entry ? !!entry.thea : !!(preset && preset.thea);
    const updateDateFields = () => {
      if (theaOn) {
        // Theas Bücherregal: kein Lesestatus, kein Bücherregal-Haken, nur Bewertung
        for (const f of [statusField, ownedField, startedField, finishedField, progressField, chaptersField, pagesField]) f.hidden = true;
        ratingField.hidden = false;
        return;
      }
      statusField.hidden = false;
      ownedField.hidden = false;
      const st = statusSelect.value;
      startedField.hidden = !["reading", "read", "dropped"].includes(st);
      finishedField.hidden = !["read", "dropped"].includes(st);
      finishedLabel.textContent = st === "dropped" ? "Abgebrochen am" : "Beendet am";
      progressLabel.textContent = st === "dropped" ? "Abgebrochen bei Seite" : "Aktuelle Seite";
      progressField.hidden = !["reading", "dropped"].includes(st);
      chaptersField.hidden = st !== "reading";
      pagesField.hidden = false; // Seitenzahl lässt sich bei jedem Status nachtragen (nicht nur beim Lesen)
      ratingField.hidden = st === "want" || st === "tbr"; // Merkliste und Möchte ich lesen: noch nichts zu bewerten
    };
    const progressField = el("label", { className: "field" }, progressLabel);
    const progress = el("input", {
      id: "f-progress",
      type: "number",
      min: "0",
      value: entry && entry.progress != null ? entry.progress : "",
    });
    if (book.pages) progress.max = String(book.pages);
    progressField.append(progress);
    // Kapitelzahl kennt keine Datenquelle: optional selbst eintragen, dann gibt es den Fortschritt in Kapiteln
    const chaptersField = el("label", { className: "field" }, "Anzahl Kapitel (optional, für Fortschritt in Kapiteln)");
    const chaptersInput = el("input", {
      id: "f-chapters",
      type: "number",
      min: "1",
      value: entry && entry.chaptersTotal != null ? entry.chaptersTotal : "",
    });
    chaptersField.append(chaptersInput);
    const pagesField = el("label", { className: "field" }, "Seitenzahl des Buchs (optional, z. B. falls oben keine bekannt ist)");
    const pagesInput = el("input", {
      id: "f-pages",
      type: "number",
      min: "1",
      value: entry && entry.pagesTotal != null ? entry.pagesTotal : "",
      placeholder: book.catalogPages || book.pages || "",
    });
    pagesField.append(pagesInput);
    const ratingWidget = makeRatingSwipe(entry && entry.rating ? Number(entry.rating) : 0, theaOn ? "♥" : "★", () => (quickSave.hidden = false));
    const ratingField = el("div", { className: "field" }, "Bewertung", ratingWidget.root);

    updateDateFields();
    // Status und Bücherregal-Haken hängen zusammen: Möchte ich lesen = im Regal, Merkliste = nicht im Regal
    statusSelect.onchange = () => {
      if (statusSelect.value === "tbr") ownedBox.checked = true;
      else if (statusSelect.value === "want") ownedBox.checked = false;
      updateDateFields();
      onGenres();
    };
    ownedBox.onchange = () => {
      if (statusSelect.value === "want" && ownedBox.checked) statusSelect.value = "tbr";
      else if (statusSelect.value === "tbr" && !ownedBox.checked) statusSelect.value = "want";
      updateDateFields();
      onGenres();
    };

    // Cover tauschen / hochladen
    const coverMsg = el("div", { className: "meta", role: "status" });
    const fileInput = el("input", { type: "file", accept: "image/*", hidden: true });
    const uploadBtn = el(
      "button",
      { className: "btn secondary small", type: "button" },
      book.cover ? "Cover ändern" : "Cover hochladen"
    );
    uploadBtn.onclick = () => fileInput.click();
    const refreshCover = () => {
      coverSlot.firstElementChild.replaceWith(coverElement(book));
      resetBtn.hidden = !customCover;
      quickSave.hidden = false; // Speichern-Symbol oben einblenden
    };
    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      if (!file) return;
      coverMsg.textContent = "Lade hoch …";
      try {
        const url = await uploadCover(book, file);
        customCover = url;
        book = {
          ...book,
          cover: url,
          originalCover: book.originalCover !== undefined ? book.originalCover : book.cover,
        };
        coverMsg.textContent = "";
        refreshCover();
      } catch (err) {
        coverMsg.textContent = "Upload hat nicht geklappt: " + err.message;
      }
      fileInput.value = "";
    };
    const resetBtn = el("button", { className: "btn secondary small", type: "button" }, "Standard-Cover");
    resetBtn.hidden = !customCover;
    resetBtn.onclick = () => {
      customCover = null;
      book = { ...book, cover: book.originalCover || null };
      coverMsg.textContent = "Standard-Cover. Mit „Speichern“ übernehmen.";
      refreshCover();
    };
    // Anderes Cover aus dem Netz aussuchen (z. B. wenn das gezeigte Cover falsch oder ein Platzhalter ist)
    const findBtn = el("button", { className: "btn secondary small", type: "button" }, "Cover suchen");
    const choices = el("div", { className: "cover-choices" });
    findBtn.onclick = async () => {
      findBtn.disabled = true;
      coverMsg.textContent = "Suche Cover …";
      choices.replaceChildren();
      const urls = await coverChoices(book);
      // Erst alle Bilder im Hintergrund laden und nur die brauchbaren auf einmal einsetzen. Sonst verschwinden beim Wischen
      // nachgeladene Bilder wieder, die Leiste wird kürzer und springt an den Anfang zurück.
      const loaded = await Promise.all(urls.map((url) => new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve(probe.naturalWidth >= 60 ? url : null);
        probe.onerror = () => resolve(null);
        probe.src = url;
        setTimeout(() => resolve(null), 8000);
      })));
      const usable = loaded.filter(Boolean);
      findBtn.disabled = false;
      coverMsg.textContent = usable.length ? "Tippe auf das passende Cover." : "Leider nichts gefunden. Du kannst ein eigenes Cover hochladen.";
      for (const url of usable) {
        const img = el("img", { src: url, alt: "Cover-Vorschlag", width: 80, height: 120 });
        img.onclick = () => {
          customCover = url;
          book = { ...book, cover: url, originalCover: book.originalCover !== undefined ? book.originalCover : book.cover };
          choices.replaceChildren();
          coverMsg.textContent = "Cover gewählt. Mit „Speichern“ übernehmen.";
          refreshCover();
        };
        choices.append(img);
      }
    };
    // Stift unten rechts am Cover öffnet ein kleines Menü
    uploadBtn.className = findBtn.className = resetBtn.className = "cover-menu-item";
    uploadBtn.textContent = "Cover hochladen";
    // Ausgabe wechseln: Pfeil-Symbol am Steckbrief (gilt für Verlag, Jahr, Seiten, ISBN, Cover)
    const editionBtn = el("button", { className: "facts-swap", type: "button", "aria-label": "Ausgabe wechseln", title: "Ausgabe wechseln" });
    editionBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h14M14 4l4 4-4 4"/><path d="M20 16H6M10 12l-4 4 4 4"/></svg>';
    editionBtn.hidden = !entry;
    editionBtn.onclick = (ev) => {
      ev.stopPropagation();
      switchEditionDialog(book, (id) => {
        const nb = myLibrary.find((b) => b.id === id) || myKids.find((b) => b.id === id);
        if (nb) showDetail(nb);
      });
    };
    const menu = el("div", { className: "cover-menu", hidden: true }, uploadBtn, findBtn, resetBtn);
    const penBtn = el("button", { className: "cover-pen", type: "button", "aria-label": "Cover bearbeiten" });
    penBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14 7l3 3"/></svg>';
    penBtn.onclick = (ev) => { ev.stopPropagation(); menu.hidden = !menu.hidden; };
    const closeMenu = () => { menu.hidden = true; };
    uploadBtn.addEventListener("click", closeMenu);
    findBtn.addEventListener("click", closeMenu);
    resetBtn.addEventListener("click", closeMenu);
    coverSlot.classList.add("has-pen");
    coverSlot.append(penBtn, menu, fileInput);
    document.addEventListener("click", (ev) => { if (!menu.hidden && !menu.contains(ev.target)) menu.hidden = true; });
    coverTools.append(coverMsg, choices);

    // Eigener Titel (nur für dein Regal; leer = Originaltitel)
    const origTitle = book.originalTitle || book.title;
    const titleInput = el("input", { type: "text", maxLength: 200, value: book.title, placeholder: origTitle });
    titleInput.setAttribute("aria-label", "Titel");
    titleInput.oninput = () => (quickSave.hidden = false);
    const titleField = el("div", { className: "field" }, "Titel (nur für dich)", titleInput);
    const readTitle = () => {
      const t = titleInput.value.trim();
      return t && t !== origTitle ? t : null;
    };

    // Band und Beschreibung (für beide sichtbar)
    const autoVol = splitVolume(book).volume;
    const curVol = entry && entry.volume ? String(entry.volume) : !entry && preset && preset.volume ? preset.volume : "";
    const volOptions = [["", autoVol ? `Automatisch (Band ${autoVol})` : "Kein Band"]];
    volOptions.push(["0", "Prequel (vor Band 1)"], ["0.2", "Prequel 2"], ["0.3", "Prequel 3"]);
    for (let i = 1; i <= 13; i++) volOptions.push([String(i), `Band ${i}`]);
    volOptions.push(["101", "Bonus"]);
    if (curVol && !volOptions.some(([v]) => v === curVol)) volOptions.push([curVol, volLabel(curVol)]);
    const volumeField = selectField("Band", "f-volume", volOptions, curVol);
    volumeField.querySelector("select").onchange = (ev) => {
      quickSave.hidden = false;
      showBandFact(ev.target.value || autoVol);
      syncSeriesVis();
    };
    // Reihe: Name (mit Vorschlägen aus den eigenen Reihen) und Anzahl Bände
    const seriesNames = [...new Set(myLibrary.map((b) => b.entry && b.entry.series).filter(Boolean))].sort((a, c) => collator.compare(a, c));
    const curSeriesName = entry && entry.series ? entry.series : !entry && preset && preset.series ? preset.series : "";
    const seriesSel = el("select", { id: "f-series-sel" });
    const fillSeries = (selected) => {
      const names = [...new Set([...seriesNames, selected].filter(Boolean))].sort((a, c) => collator.compare(a, c));
      seriesSel.replaceChildren(el("option", { value: "" }, "Keine Reihe"), ...names.map((n) => el("option", { value: n }, n)), el("option", { value: "__new" }, "Neue Reihe …"));
      seriesSel.value = selected || "";
    };
    const seriesInput = el("input", { id: "f-series", type: "text", maxLength: 80, placeholder: "Name der neuen Reihe", hidden: true });
    const curSeries = () => (seriesSel.value === "__new" ? seriesInput.value.trim() : seriesSel.value);
    const setSeries = (name) => { fillSeries(name); seriesInput.hidden = true; };
    fillSeries(curSeriesName);
    seriesSel.onchange = () => {
      seriesInput.hidden = seriesSel.value !== "__new";
      if (!seriesInput.hidden) seriesInput.focus();
      quickSave.hidden = false;
      syncSeriesVis();
    };
    seriesInput.oninput = () => { quickSave.hidden = false; syncSeriesVis(); };
    const seriesField = el("label", { className: "field" }, "Reihe", seriesSel, seriesInput);
    const seriesTotalField = el("span", { hidden: true });
    // Reihe und Anzahl nur zeigen, wenn ein Band gewählt (oder erkannt) ist oder schon eine Reihe eingetragen wurde
    const volSelect = volumeField.querySelector("select");
    function syncSeriesVis() {
      const show = volSelect.value !== "" || !!autoVol || curSeries() !== "";
      seriesField.hidden = !show;
      seriesTotalField.hidden = !show;
    }
    syncSeriesVis();
    // Vorschlag: erkannte Reihe (wird nie ungefragt übernommen)
    const found = !curSeries() ? detectSeries(book, myLibrary) : null;
    const seriesSuggest = el("button", { className: "chip", type: "button", hidden: !found });
    if (found) {
      seriesSuggest.textContent = `Reihe erkannt: ${found.series}${found.volume ? ", " + volLabel(found.volume) : ""} – übernehmen`;
      seriesSuggest.onclick = () => {
        setSeries(found.series);
        if (found.volume && !volSelect.value) {
          if (![...volSelect.options].some((o) => o.value === String(found.volume))) volSelect.append(el("option", { value: String(found.volume) }, volLabel(found.volume)));
          volSelect.value = String(found.volume);
          showBandFact(volSelect.value);
        }
        seriesSuggest.hidden = true;
        syncSeriesVis();
        quickSave.hidden = false;
      };
    }
    const origDesc = plainText(book.originalDescription != null ? book.originalDescription : book.description);
    const descInput = el("textarea", { id: "f-desc", rows: 6, value: plainText(book.description), placeholder: "Eigene Beschreibung …" });
    descInput.setAttribute("aria-label", "Beschreibung");
    descInput.oninput = () => (quickSave.hidden = false);
    descInput.hidden = true;
    const descEdit = el("button", { className: "desc-edit", type: "button", title: "Beschreibung ändern" }, "");
    descEdit.setAttribute("aria-label", "Beschreibung ändern");
    descEdit.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 8.5l3 3"/></svg>';
    const descHint = el("div", { className: "meta", hidden: true }, "Deine Version sieht auch Zaza.");
    descEdit.onclick = () => {
      descInput.hidden = !descInput.hidden;
      descHint.hidden = descInput.hidden;
      description.hidden = !descInput.hidden;
      if (!descInput.hidden) descInput.focus();
    };
    descBox.append(descEdit, descHint, descInput);
    const readDesc = () => {
      const t = descInput.value.trim();
      return t && t !== origDesc.trim() ? t : null;
    };

    // Genres: Vorschläge aus der Buchsuche, eigene Genres und neue; bei neuen Büchern sofort übernommen
    const selGenres = new Set(entry ? entry.genres || [] : suggestGenres(book));
    const genreBox = el("div", { className: "chips genre-chips" });
    // Kompakt: nur gewählte, vorgeschlagene und häufig genutzte Genres; der Rest hinter "+ mehr"
    let allGenres = false;
    let onGenres = () => {};
    const genreNew = el("div", { className: "genre-new" });
    const drawGenres = () => {
      const counts = genreCounts(myLibrary);
      const often = counts.filter(([, n]) => n >= 3).map(([g]) => g);
      const everything = [...new Set([...selGenres, ...suggestGenres(book), ...counts.map(([g]) => g), ...DEFAULT_GENRES])];
      const names = allGenres ? everything : [...new Set([...selGenres, ...suggestGenres(book), ...often])];
      const chips = names.map((g) => {
        const c = el("button", { className: "chip toggle" + (selGenres.has(g) ? " on" : ""), type: "button" }, g);
        c.onclick = () => {
          if (selGenres.has(g)) selGenres.delete(g);
          else selGenres.add(g);
          quickSave.hidden = false;
          drawGenres();
        };
        return c;
      });
      const hiddenCount = everything.length - names.length;
      if (allGenres || hiddenCount > 0) {
        const more = el("button", { className: "chip", type: "button" }, allGenres ? "weniger" : `+ ${hiddenCount} mehr`);
        more.onclick = () => { allGenres = !allGenres; drawGenres(); };
        chips.push(more);
      }
      genreBox.replaceChildren(...chips);
      genreNew.hidden = !allGenres;
      onGenres();
    };
    const newGenre = el("input", { type: "text", maxLength: 40, placeholder: "Neues Genre" });
    const addGenre = el("button", { className: "btn secondary small", type: "button" }, "Hinzufügen");
    const submitGenre = () => {
      const g = newGenre.value.trim();
      if (!g) return;
      selGenres.add(g);
      newGenre.value = "";
      quickSave.hidden = false;
      drawGenres();
    };
    addGenre.onclick = submitGenre;
    newGenre.onkeydown = (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitGenre(); } };
    drawGenres();
    genreNew.append(newGenre, addGenre);
    const genreField = el("div", { className: "field" }, "Genres", genreBox, genreNew);

    // Sprache: automatisch erkannt, bei Fehlern von Hand korrigierbar
    const autoLang = bookLang({ ...book, entry: null });
    const langField = selectField(
      "Sprache",
      "f-lang",
      [["", `Automatisch erkannt (${LANG_NAMES[autoLang] || "unbekannt"})`], ["en", "Englisch"], ["de", "Deutsch"], ["other", "Andere"]],
      entry && entry.language ? entry.language : ""
    );
    langField.querySelector("select").onchange = (ev) => {
      quickSave.hidden = false;
      showLangFact(ev.target.value || autoLang);
    };

    const theaBox = el("input", { id: "f-thea", type: "checkbox", checked: theaOn });
    const theaField = el("label", { className: "check" }, theaBox, " Theas Bücherregal hinzufügen");
    theaField.hidden = !kidsEnabled() || !isOwnerOfThea();
    theaBox.onchange = () => {
      theaOn = theaBox.checked;
      updateDateFields();
      ratingWidget.setMark(theaOn ? "♥" : "★");
      quickSave.hidden = false;
    };
    const SHORT_MAX = 150;
    const shortNoteArea = el("textarea", { rows: 2, maxLength: SHORT_MAX, placeholder: "Das Buch in einem Satz, ohne Spoiler (optional)" });
    shortNoteArea.value = (entry && entry.shortNote) || "";
    // Feld wächst mit dem Text, der Satz ist immer ganz sichtbar
    const fitNote = () => { shortNoteArea.style.height = "auto"; if (shortNoteArea.scrollHeight) shortNoteArea.style.height = shortNoteArea.scrollHeight + 2 + "px"; };
    shortNoteArea.style.overflow = "hidden";
    const noteCount = el("div", { className: "meta note-count" });
    const showCount = () => (noteCount.textContent = `${shortNoteArea.value.length}/${SHORT_MAX}`);
    shortNoteArea.oninput = () => { quickSave.hidden = false; fitNote(); showCount(); };
    showCount();
    shortNoteArea.addEventListener("fitnote", fitNote);
    for (const t of [0, 60, 250, 600]) setTimeout(fitNote, t);
    window.addEventListener("resize", fitNote);
    const shortNoteField = el("label", { className: "field" }, "Die Geschichte in einem Satz:", shortNoteArea, noteCount);
    // Meine Meinung zum Buch (Kurztext), mit Spoiler-Hinweis; die andere sieht sie im Journal und im Steckbrief
    const OPINION_MAX = 300;
    const opinionArea = el("textarea", { rows: 3, maxLength: OPINION_MAX, placeholder: "Meine Meinung, Bewertung oder Zusammenfassung (optional)" });
    opinionArea.value = (entry && entry.opinion) || "";
    opinionArea.style.overflow = "hidden";
    const opinionCount = el("div", { className: "meta note-count" });
    const fitOpinion = () => { opinionArea.style.height = "auto"; if (opinionArea.scrollHeight) opinionArea.style.height = opinionArea.scrollHeight + 2 + "px"; opinionCount.textContent = `${opinionArea.value.length}/${OPINION_MAX}`; };
    opinionArea.oninput = () => { quickSave.hidden = false; fitOpinion(); };
    opinionArea.addEventListener("fitnote", fitOpinion);
    for (const t of [0, 60, 250, 600]) setTimeout(fitOpinion, t);
    const spoilerBox = el("input", { type: "checkbox" });
    spoilerBox.checked = !!(entry && entry.opinionSpoiler);
    spoilerBox.onchange = () => (quickSave.hidden = false);
    const spoilerRow = el("label", { className: "check opinion-spoiler" }, spoilerBox, " ⚠ Enthält Spoiler");
    // Spoiler-Haken rechts über dem Meinungsfeld, in einer Zeile mit der Überschrift
    const opinionHead = el("div", { className: "opinion-head" }, el("span", {}, "Meine Meinung"), spoilerRow);
    const opinionField = el("div", { className: "field" }, opinionHead, opinionArea, opinionCount);
    // Bei Sachbuch, Reiseführer, Ratgeber, Kochbuch entfallen Ein-Satz-Text und Meinung
    // Auf der Merkliste ebenfalls ausgeblendet (noch nicht gelesen)
    onGenres = () => { const hide = [...selGenres].some((g) => /sachbuch|reiseführer|ratgeber|koch/i.test(g)) || statusSelect.value === "want"; shortNoteField.hidden = hide; opinionField.hidden = hide; };
    onGenres();
    const notesField = entry && !(entry.status === "want" && !entry.owned) ? notesSection(book) : null;
    const saveBtn = el("button", { className: "btn", type: "button" }, entry ? "Speichern" : theaOn ? "Zu Theas Bücherregal" : "Zur Bibliothek");
    const msg = el("p", { role: "status", className: "meta" });

    // Kleines Speichern-Symbol oben (nach Cover-Änderung), damit man nicht nach unten scrollen muss
    const quickSave = el("button", { className: "quick-save", type: "button", hidden: true });
    quickSave.setAttribute("aria-label", "Speichern");
    quickSave.title = "Speichern";
    quickSave.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3h11l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v6h8V3"/><rect x="7" y="13" width="10" height="8" rx="1"/></svg>';
    quickSave.onclick = () => {
      saveBtn.click();
      // Hinweise (z. B. fehlendes Datum) auch oben anzeigen
      const mirror = () => {
        if (msg.textContent) coverMsg.textContent = msg.textContent;
      };
      mirror();
      setTimeout(mirror, 1500);
    };
    saveBtn.onclick = async () => {
      const choice = theaOn ? "" : $("f-status").value;
      const status = theaOn ? null : choice === "tbr" ? "want" : choice || null;
      const owned = theaOn ? false : choice === "tbr" ? true : choice === "want" ? false : $("f-owned").checked;
      if (!theaOn && !status && !owned && !curSeries()) {
        msg.textContent = "Wähle eine Leseliste oder setze den Haken für das Bücherregal.";
        return;
      }
      // Unvollständig eingegebene Daten nicht stillschweigend durch "heute" ersetzen
      if ((!startedField.hidden && startedDate.bad()) || (!finishedField.hidden && finishedDate.bad())) {
        msg.textContent = "Bitte gib das Datum als TT.MM.JJJJ ein (z. B. 14.03.2023) oder lösche es ganz.";
        return;
      }
      const startedAt = !startedField.hidden ? startedDate.value() : null;
      const finishedAt = !finishedField.hidden ? finishedDate.value() : null;
      if (startedAt && finishedAt && finishedAt < startedAt) {
        msg.textContent = "Das Enddatum liegt vor dem Startdatum.";
        return;
      }
      const giftNow = giftPending && !entry;
      giftPending = false;
      saveBtn.disabled = true;
      const finishing = status === "read" && !(entry && entry.status === "read") && !theaOn;
      if (finishing) partyHold = true;
      try {
        const newRating = ratingWidget.value() || null;
        await saveEntry(book, {
          status,
          owned,
          audiobook: $("f-audio").checked,
          ebook: $("f-ebook").checked,
          genres: [...selGenres],
          language: $("f-lang").value || null,
          volume: $("f-volume").value || null,
          series: curSeries() || null,
          seriesTotal: curSeries() ? seriesTotalOf(curSeries()) : null,
          seriesPrequels: curSeries() ? seriesExtrasOf(curSeries()).prequels : null,
          seriesBonus: curSeries() ? seriesExtrasOf(curSeries()).bonus : null,
          thea: theaOn,
          customDescription: readDesc(),
          shortNote: shortNoteArea.value.trim().slice(0, SHORT_MAX) || null,
          opinion: opinionArea.value.trim().slice(0, OPINION_MAX) || null,
          opinionSpoiler: spoilerBox.checked,
          startedAt,
          finishedAt,
          customCover,
          customTitle: readTitle(),
          pagesTotal: $("f-pages").value !== "" ? Math.max(1, Math.round(Number($("f-pages").value))) : null,
          chaptersTotal: $("f-chapters").value !== "" ? Math.max(1, Math.round(Number($("f-chapters").value))) : null,
          progress: (status === "reading" || status === "dropped") && $("f-progress").value !== "" ? Number($("f-progress").value) : null,
          rating: ratingWidget.value() || null,
        });
        // Bewertung geändert: Sterne in automatisierten Pinnwand-Beiträgen zu diesem Buch angleichen
        if (entry && (entry.rating || null) !== newRating) {
          await sb.from("posts").update({ rating: newRating }).eq("user_id", me.id).eq("book_id", book.id).eq("auto", true).is("auto_kind", null);
        }
        await reloadMyLibrary();
        $("detail").close();
        $("add-dialog").close();
        renderLibrary();
        renderHome();
        renderKids();
        // Neu als "Gelesen" markiert: nach Sternen und Bewertung fragen (Kinderbücher zählen nicht)
        if (status === "read" && !(entry && entry.status === "read") && myLibrary.some((b) => b.id === book.id)) {
          // Über den Steckbrief (Dropdown): kein Zurück-Knopf, das Buch gilt dann als irgendwann gelesen
          openFinishDialog(myLibrary.find((b) => b.id === book.id), null);
        } else if (finishing) {
          releaseParty();
        }
        if (giftNow) {
          const added = myLibrary.find((b) => b.id === book.id);
          if (added) setTimeout(() => giftAdded(added), 350);
        }
      } catch (err) {
        if (finishing) releaseParty();
        msg.textContent = "Speichern hat nicht geklappt: " + err.message;
        saveBtn.disabled = false;
      }
    };

    const actions = el("div", { className: "actions" }, saveBtn);
    if (entry) {
      const removeBtn = el("button", { className: "btn secondary", type: "button" }, "Entfernen");
      removeBtn.onclick = async () => {
        try {
          await removeEntry(book.id);
          await reloadMyLibrary();
          $("detail").close();
          renderLibrary();
          renderHome();
        } catch (err) {
          msg.textContent = "Entfernen hat nicht geklappt: " + err.message;
        }
      };
      actions.append(removeBtn);
      if (canReport()) {
        const reportBtn = el("button", { className: "btn secondary", type: "button" }, "Fehler melden");
        reportBtn.onclick = () => openReportDialog(book);
        actions.append(reportBtn);
      }
    }
    // Bewertung nachträglich auf die Pinnwand bringen (z. B. nach "Überspringen")
    const pinRow = el("div", { className: "field" });
    if (entry && entry.status === "read" && !theaOn) {
      const pinBtn = el("button", { className: "btn secondary", type: "button" }, "Bewertung auf die Pinnwand");
      pinBtn.onclick = () => {
        const cur = myLibrary.find((b) => b.id === book.id);
        if (!cur) return;
        $("detail").close();
        openFinishDialog(cur, null);
      };
      pinRow.append(pinBtn);
    } else pinRow.hidden = true;
    const paneInfo = el("div", { className: "detail-pane" }, coverTools, descBox, shortNoteField, opinionField, titleField, volumeField, seriesSuggest, seriesField, seriesTotalField, statusField, ratingField, pinRow, startedField, finishedField, ownedField, theaField, audioField, ebookField, genreField, langField, progressField, pagesField, chaptersField, actions, msg);
    // Neues, noch unbekanntes Buch (z. B. aus den Empfehlungen): leere Felder erst zeigen, wenn es in der Bibliothek ist
    if (!entry) for (const f of [shortNoteField, opinionField, titleField, volumeField, seriesSuggest, seriesField, seriesTotalField, langField, chaptersField, pagesField]) f.classList.add("later-field");
    if (notesField) {
      // Chips: zwischen Steckbrief und Notizen wechseln
      const paneNotes = el("div", { className: "detail-pane", hidden: true }, notesField);
      const tabInfo = el("button", { className: "chip toggle on", type: "button" }, "Steckbrief");
      const tabNotes = el("button", { className: "chip toggle", type: "button" }, "Meine Notizen");
      const showTab = (notes) => {
        paneInfo.hidden = notes;
        paneNotes.hidden = !notes;
        tabInfo.classList.toggle("on", !notes);
        tabNotes.classList.toggle("on", notes);
        content.classList.toggle("notes-mode", notes);
        if (!notes) setTimeout(() => { shortNoteArea.dispatchEvent(new Event("fitnote")); opinionArea.dispatchEvent(new Event("fitnote")); }, 0);
        if (typeof editionBtn !== "undefined" && entry) editionBtn.hidden = notes;
      };
      tabInfo.onclick = () => showTab(false);
      tabNotes.onclick = () => showTab(true);
      content.append(el("div", { className: "chips detail-tabs" }, tabInfo, tabNotes, ...(typeof editionBtn !== "undefined" && !editionBtn.hidden ? [editionBtn] : [])), paneInfo, paneNotes, quickSave);
    } else content.append(paneInfo, quickSave);
  }

  $("detail-content").replaceChildren(content);
  if (!$("detail").open) $("detail").showModal();
}

// ---------- Bibliothek ----------

async function renderLibrary() {
  if (!$("view-want").hidden && !wantFriendView) renderWantPage();
  $("lib-mine").className = libView === "mine" ? "btn" : "btn secondary";
  $("lib-friend").className = libView === "friend" ? "btn" : "btn secondary";
  $("lib-friend").hidden = false; // immer sichtbar; ohne Verbindung erscheint ein Hinweis
  $("lib-friend").textContent = `${friendNick}s Bücher`;
  if ($("fav-sub")) $("fav-sub").textContent = `Diese Bücher erscheinen in deinem für ${friendNick} sichtbaren Profil.`;
  $("lib-mine").className = libView === "mine" ? "btn" : "btn secondary";
  $("lib-friend").className = libView === "friend" ? "btn" : "btn secondary";
  try {
    localStorage.setItem("coread-lib-view", libView);
  } catch (e) {}

  if (libView === "mine") {
    renderLists(myLibrary, false);
  } else if (!friend) {
    $("lib-lists").replaceChildren();
    $("library").replaceChildren();
    $("library-status").textContent = `Du bist noch nicht mit ${friendNick} verbunden. Im Reiter „${friendNick}“ (zwei Personen unten) kannst du den Einladungscode eingeben oder teilen.`;
  } else if (friend) {
    $("lib-friend").hidden = false;
    $("lib-lists").replaceChildren();
    $("library").replaceChildren();
    $("library-status").textContent = "Lade …";
    try {
      renderLists(await fetchLibrary(friend.id), true);
    } catch (err) {
      $("library-status").textContent = "Konnte die Bibliothek nicht laden.";
    }
  }
}

let libBooks = [];
let libReadOnly = false;
let libQuery = "";
let libSort = "added";
let libGenre = "";
let libLang = "";

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// Alle Suchwörter müssen irgendwo im Buch vorkommen (Titel, Autor:in, Verlag, Genre, ISBN …)
function matchesQuery(book, query = libQuery) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = normalize(
    [book.title, book.subtitle, book.authors.join(" "), book.publisher, book.categories.join(" "), book.isbn, book.publishedDate].join(" ")
  );
  return words.every((w) => hay.includes(w));
}

const collator = new Intl.Collator("de", { sensitivity: "base", numeric: true });

// Sortierschlüssel Autor:in: Nachname (letztes Wort) des ersten Autors, dann der volle Name
function authorKey(book) {
  const first = book.authors[0] || "";
  const last = first.trim().split(/\s+/).pop() || "";
  return last + " " + first;
}

function sortBooks(list, mode = libSort) {
  const sorted = [...list];
  if (mode === "title") {
    sorted.sort((a, b) => collator.compare(a.title, b.title));
  } else if (mode === "author") {
    sorted.sort(
      (a, b) =>
        !a.authors.length - !b.authors.length ||
        collator.compare(authorKey(a), authorKey(b)) ||
        collator.compare(a.title, b.title)
    );
  } else if (mode === "series") {
    // Reihe A–Z, darin Prequel zuerst, dann Band 1, 2, …; Bücher ohne Reihe ans Ende
    sorted.sort(
      (a, b) =>
        !(a.entry && a.entry.series) - !(b.entry && b.entry.series) ||
        collator.compare((a.entry && a.entry.series) || "", (b.entry && b.entry.series) || "") ||
        (volumeOf(a) ?? 999) - (volumeOf(b) ?? 999) ||
        collator.compare(a.title, b.title)
    );
  } else if (mode === "rating") {
    // beste zuerst, Bücher ohne Bewertung ans Ende
    sorted.sort(
      (a, b) => (b.entry.rating || 0) - (a.entry.rating || 0) || collator.compare(a.title, b.title)
    );
  }
  return sorted; // "added": Reihenfolge der Datenbank (zuletzt hinzugefügt zuerst)
}

// Zeigt die Unterlisten (Regal, Ungelesen, Lese ich gerade, Abgeschlossen, Merkliste)
function renderLists(books, readOnly) {
  libBooks = books;
  libReadOnly = readOnly;
  $("lib-add").hidden = readOnly; // bei der Bibliothek der Freundin nicht hinzufügen
  $("lib-select").hidden = readOnly;
  if (readOnly && libSelectMode) setSelectMode(false);
  const searching = normalize(libQuery).trim() !== "" || libGenre !== "" || libLang !== "";

  // Genre-Auswahl mit Anzahl; "Ohne Genre" zeigt, was noch zugeordnet werden muss
  const gSel = $("lib-genre");
  const gCounts = genreCounts(books);
  const noGenre = books.filter((b) => !(b.entry.genres || []).length).length;
  if (libGenre && libGenre !== "__none" && !gCounts.some(([g]) => g === libGenre)) libGenre = "";
  gSel.replaceChildren(
    el("option", { value: "" }, "Alle Genres"),
    ...gCounts.map(([g, n]) => el("option", { value: g }, `${g} (${n})`)),
    el("option", { value: "__none" }, `Ohne Genre (${noGenre})`)
  );
  gSel.value = libGenre;
  gSel.onchange = () => {
    libGenre = gSel.value;
    renderLists(libBooks, libReadOnly);
  };
  const matchesGenre = (b) => !libGenre || (libGenre === "__none" ? !(b.entry.genres || []).length : (b.entry.genres || []).includes(libGenre));

  // Sprach-Filter: Englisch, Deutsch, Andere; die Sprache wird aus Sprachangabe, ISBN und Titel erkannt
  const lSel = $("lib-lang");
  const langCount = (code) => books.filter((b) => (code === "other" ? !["en", "de"].includes(bookLang(b)) : bookLang(b) === code)).length;
  lSel.replaceChildren(
    el("option", { value: "" }, "Alle Sprachen"),
    el("option", { value: "en" }, `Englisch (${langCount("en")})`),
    el("option", { value: "de" }, `Deutsch (${langCount("de")})`),
    el("option", { value: "other" }, `Andere oder unbekannt (${langCount("other")})`)
  );
  lSel.value = libLang;
  lSel.onchange = () => {
    libLang = lSel.value;
    renderLists(libBooks, libReadOnly);
  };
  const matchesLang = (b) => !libLang || (libLang === "other" ? !["en", "de"].includes(bookLang(b)) : bookLang(b) === libLang);

  const buttons = LISTS.filter(([key]) => key !== "want" && (key !== "flagged" || (!readOnly && (libList === "flagged" || books.some((b) => b.entry.flagKind))))).map(([key, label, test]) => {
    const count = books.filter(test).filter((b) => matchesQuery(b)).filter(matchesGenre).filter(matchesLang).length;
    const btn = el(
      "button",
      { className: key === libList ? "btn" : "btn secondary", type: "button" },
      `${label} (${count})`
    );
    btn.onclick = () => {
      libList = key;
      renderLists(libBooks, libReadOnly);
    };
    return btn;
  });
  $("lib-lists").replaceChildren(...buttons);

  if (libList === "want" || (libList === "flagged" && readOnly)) libList = "shelf"; // Merkliste hat eine eigene Unterseite
  const [, label, test] = LISTS.find(([key]) => key === libList);
  const shown = sortBooks(books.filter(test).filter((b) => matchesQuery(b)).filter(matchesGenre).filter(matchesLang));
  libShown = shown;
  const who = readOnly && friend ? friend.display_name + ": " : "";
  if (shown.length) {
    $("library-status").textContent = searching ? `${who}${label}: ${shown.length} Treffer` : `${who}${label}`;
  } else {
    $("library-status").textContent = searching
      ? `${who}Keine Treffer in „${label}“.`
      : `${who}Noch nichts in „${label}“.`;
  }
  renderGrid($("library"), shown, readOnly, libList);
}

// ---------- Sammelsetzen: mehrere Bücher auf einmal ändern ----------

let libSelectMode = false;
let libShown = [];
const libSelected = new Map();

function paintSelectBar() {
  $("select-bar").hidden = !libSelectMode;
  $("lib-select").classList.toggle("secondary", !libSelectMode);
  $("select-count").textContent = libSelected.size === 1 ? "1 Buch" : `${libSelected.size} Bücher`;
  $("select-edit").disabled = !libSelected.size;
}

function setSelectMode(on) {
  libSelectMode = on;
  if (!on) libSelected.clear();
  for (const card of document.querySelectorAll("#library .card")) card.classList.remove("selected");
  document.body.classList.toggle("selecting", on);
  paintSelectBar();
}

$("lib-select").onclick = () => setSelectMode(!libSelectMode);
$("select-done").onclick = () => setSelectMode(false);
$("select-all").onclick = () => {
  const all = libShown.length > 0 && libShown.every((b) => libSelected.has(b.id));
  libSelected.clear();
  if (!all) for (const b of libShown) libSelected.set(b.id, b);
  renderLists(libBooks, libReadOnly);
  paintSelectBar();
};
$("select-edit").onclick = () => openBulkDialog();

function openBulkDialog() {
  const books = [...libSelected.values()].map((b) => myLibrary.find((x) => x.id === b.id) || b);
  if (!books.length) return;
  const dlg = el("dialog", { className: "sheet series-pick" });
  const close = () => { dlg.close(); dlg.remove(); };
  const statusSel = el(
    "select",
    {},
    el("option", { value: "" }, "Nicht ändern"),
    el("option", { value: "none" }, "Keine Leseliste"),
    el("option", { value: "tbr" }, "Möchte ich lesen"),
    el("option", { value: "want" }, "Merkliste")
  );
  const genres = genreCounts(myLibrary).map(([g]) => g);
  const genreSel = el("select", {}, el("option", { value: "" }, "Nicht ändern"), ...genres.map((g) => el("option", { value: g }, g)), el("option", { value: "__new" }, "Neues Genre …"));
  const newGenre = el("input", { type: "text", placeholder: "Name des neuen Genres", autocomplete: "off" });
  newGenre.hidden = true;
  genreSel.onchange = () => { newGenre.hidden = genreSel.value !== "__new"; };
  const langSel = el(
    "select",
    {},
    el("option", { value: "__keep" }, "Nicht ändern"),
    el("option", { value: "__clear" }, "Automatisch erkennen"),
    el("option", { value: "en" }, "Englisch"),
    el("option", { value: "de" }, "Deutsch"),
    el("option", { value: "other" }, "Andere")
  );
  const volSel = el(
    "select",
    {},
    el("option", { value: "__keep" }, "Nicht ändern"),
    el("option", { value: "__clear" }, "Kein Band"),
    el("option", { value: "0" }, "Prequel (vor Band 1)"),
    el("option", { value: "0.2" }, "Prequel 2"),
    el("option", { value: "0.3" }, "Prequel 3"),
    ...Array.from({ length: 13 }, (_, i) => el("option", { value: String(i + 1) }, `Band ${i + 1}`)),
    el("option", { value: "101" }, "Bonus")
  );
  const serNames = [...seriesGroups(myLibrary).keys()].sort((a, b) => collator.compare(a, b));
  const serSel = el(
    "select",
    {},
    el("option", { value: "__keep" }, "Nicht ändern"),
    el("option", { value: "__clear" }, "Keine Reihe"),
    ...serNames.map((n) => el("option", { value: n }, n)),
    el("option", { value: "__new" }, "Neue Reihe …")
  );
  const newSer = el("input", { type: "text", placeholder: "Name der neuen Reihe", autocomplete: "off" });
  newSer.hidden = true;
  serSel.onchange = () => { newSer.hidden = serSel.value !== "__new"; };
  const msg = el("p", { className: "meta", role: "status" });
  const apply = el("button", { className: "btn", type: "button" }, "Anwenden");
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
  cancel.onclick = close;
  const closeX = el("button", { className: "close", type: "button", "aria-label": "Schließen" }, "✕");
  closeX.onclick = close;
  apply.onclick = async () => {
    const stChoice = statusSel.value;
    const genre = genreSel.value === "__new" ? newGenre.value.trim() : genreSel.value;
    const langChoice = langSel.value, volChoice = volSel.value;
    const serChoice = serSel.value === "__new" ? newSer.value.trim() || "__keep" : serSel.value;
    if (!stChoice && !genre && langChoice === "__keep" && volChoice === "__keep" && serChoice === "__keep") { msg.textContent = "Wähle mindestens eine Änderung."; return; }
    apply.disabled = true;
    let done = 0, skipped = 0;
    try {
      for (const b of books) {
        const e = { ...b.entry };
        let changed = false;
        if (stChoice) {
          // Abgeschlossene, laufende und abgebrochene Bücher behalten ihren Status
          if (["read", "reading", "dropped"].includes(e.status)) { skipped++; }
          else {
            if (stChoice === "none") { e.status = null; e.owned = true; }
            if (stChoice === "tbr") { e.status = "want"; e.owned = true; }
            if (stChoice === "want") { e.status = "want"; e.owned = false; }
            changed = true;
          }
        }
        if (genre) {
          const cur = e.genres || [];
          if (!cur.includes(genre)) { e.genres = [...cur, genre]; changed = true; }
        }
        if (langChoice !== "__keep") { e.language = langChoice === "__clear" ? null : langChoice; changed = true; }
        if (serChoice !== "__keep") {
          if (serChoice === "__clear") { e.series = null; e.seriesTotal = null; e.seriesPrequels = null; e.seriesBonus = null; }
          else {
            const ex = seriesExtrasOf(serChoice);
            e.series = serChoice;
            e.seriesTotal = seriesTotalOf(serChoice);
            e.seriesPrequels = ex.prequels;
            e.seriesBonus = ex.bonus;
          }
          changed = true;
        }
        if (volChoice !== "__keep") { e.volume = volChoice === "__clear" ? null : volChoice; changed = true; }
        if (changed) {
          await saveEntry(b, e);
          done++;
        }
        msg.textContent = `${done} von ${books.length} geändert …`;
      }
      await reloadMyLibrary();
      close();
      setSelectMode(false);
      renderLibrary();
      renderHome();
      if (skipped) alert(`${skipped} ${skipped === 1 ? "Buch ist" : "Bücher sind"} abgeschlossen, in Lektüre oder abgebrochen und ${skipped === 1 ? "wurde" : "wurden"} beim Status übersprungen.`);
    } catch (err) {
      msg.textContent = "Konnte nicht alles speichern: " + (err.message || err);
      apply.disabled = false;
    }
  };
  dlg.append(
    closeX,
    el("h2", {}, books.length === 1 ? "1 Buch ändern" : `${books.length} Bücher ändern`),
    el("div", { className: "field" }, "Status", statusSel),
    el("div", { className: "field" }, "Genre hinzufügen", genreSel, newGenre),
    el("div", { className: "field" }, "Reihe", serSel, newSer),
    el("div", { className: "field" }, "Sprache", langSel),
    el("div", { className: "field" }, "Band", volSel),
    msg,
    el("div", { className: "actions" }, apply, cancel)
  );
  document.body.append(dlg);
  dlg.showModal();
}

// Vorbelegung je Liste beim Hinzufügen über "+"
const PRESETS = {
  shelf: { owned: true, status: "" },
  none: { owned: true, status: "" },
  unread: { owned: true, status: "want" },
  read: { owned: false, status: "read" },
  want: { owned: false, status: "want" },
  dropped: { owned: false, status: "dropped" },
  thea: { owned: false, status: "", thea: true },
};

$("lib-add").onclick = () => {
  addKind = null;
  $("import-open").hidden = false;
  const [, label] = LISTS.find(([key]) => key === libList);
  $("add-title").textContent = `Buch hinzufügen: ${label}`;
  $("add-query").value = ""; // altes Suchwort nicht stehen lassen
  $("add-status").textContent = "";
  $("add-results").replaceChildren();
  $("add-dialog").showModal();
  $("add-query").focus();
};
$("add-close").onclick = () => $("add-dialog").close();
$("add-dialog").addEventListener("close", () => { addKind = null; addFrom = null; seriesTarget = null; });
let addSearchToken = 0;
let addLiveTimer = null;
$("add-query").addEventListener("input", () => {
  clearTimeout(addLiveTimer);
  if ($("add-query").value.trim().length < 3) return;
  addLiveTimer = setTimeout(() => $("add-form").onsubmit(new Event("submit", { cancelable: true })), 450);
});
$("add-form").onsubmit = async (event) => {
  event.preventDefault();
  clearTimeout(addLiveTimer);
  const myToken = ++addSearchToken;
  const preset = addFrom === "series" && seriesTarget ? { owned: false, status: "", series: seriesTarget.name, volume: String(seriesTarget.vol) } : (PRESETS[addFrom || libList] || PRESETS.shelf);
  // Treffer bleiben stehen, bis die neuen da sind (sonst springt das Fenster bei jeder Eingabe)
  if (!$("add-results").children.length) $("add-status").textContent = "Suche läuft …";
  try {
    let books = await searchBooks($("add-query").value, $("add-lang").value);
    if (myToken !== addSearchToken) return;
    let ownCount = 0;
    if (addKind) {
      // Profil-Listen: zuerst die eigene Bibliothek (inkl. geändertem Cover), dann weitere Treffer
      const own = libraryMatches($("add-query").value);
      ownCount = own.length;
      const ownIds = new Set(own.map((b) => b.id));
      books = [...own, ...books.filter((b) => !ownIds.has(b.id))];
    }
    $("add-status").textContent = books.length
      ? ownCount ? `${ownCount} aus deiner Bibliothek, dazu ${books.length - ownCount} weitere Treffer` : `${books.length} Treffer`
      : "Keine Treffer.";
    $("add-results").replaceChildren(
      ...books.map((book) => {
        const card = bookCard(book, false);
        card.onclick = () => (addKind ? addProfileBook(addKind, book) : showDetail(book, false, preset, false, addFrom === "want" ? "search" : false));
        return card;
      })
    );
  } catch (err) {
    $("add-status").textContent = err.message;
  }
};

// ---------- ISBN-Scan mit der Handykamera ----------

// iPhone/Safari kann Barcodes nicht selbst lesen, daher wird bei Bedarf eine kleine Bibliothek nachgeladen.
// Bibliothek (barcode-detector 3.2.6) und Lese-Modul (zxing-wasm 3.1.9) liegen im Repo unter assets/scanner,
// damit der Scan nicht von einem Fremdserver (CDN) abhängt.
const SCANNER_URL = "assets/scanner/ponyfill.js?v=1";
let scanLib = null;
let scanStream = null;
let scanRun = 0; // zählt hoch, sobald ein Scan beendet wird; ältere Durchläufe hören dann auf

function loadScanner() {
  if (!scanLib) {
    scanLib = new Promise((resolve, reject) => {
      const script = el("script", { src: SCANNER_URL });
      script.onload = () => {
        try {
          const api = window.BarcodeDetectionAPI;
          api.setZXingModuleOverrides({
            locateFile: (path, prefix) => (path.endsWith(".wasm") ? "assets/scanner/" + path + "?v=1" : prefix + path),
          });
          resolve(new api.BarcodeDetector({ formats: ["ean_13"] }));
        } catch (err) {
          scanLib = null;
          reject(err);
        }
      };
      script.onerror = () => {
        script.remove();
        scanLib = null; // beim nächsten Versuch neu laden
        reject(new Error("Der Scanner konnte nicht geladen werden."));
      };
      document.head.append(script);
    });
  }
  return scanLib;
}

// Buch-Barcodes sind EAN-13 mit 978/979 vorne (der Preis-Barcode daneben wird so ignoriert)
function bookIsbn(codes) {
  const hit = codes.find((c) => /^97[89]\d{10}$/.test(c.rawValue));
  return hit ? hit.rawValue : null;
}

function stopScan() {
  scanRun++;
  if (scanStream) scanStream.getTracks().forEach((track) => track.stop());
  scanStream = null;
  $("scan-video").srcObject = null;
  $("scan-panel").hidden = true;
  $("scan-start").hidden = false;
}

async function startScan() {
  stopScan();
  const run = scanRun;
  $("scan-start").hidden = true;
  $("scan-panel").hidden = false;
  $("scan-view").hidden = false;
  $("scan-status").textContent = "Kamera wird gestartet …";
  $("add-status").textContent = "";
  $("add-results").replaceChildren();
  $("add-query").blur(); // Tastatur einklappen
  try {
    const detectorReady = loadScanner();
    detectorReady.catch(() => {}); // Fehler wird unten beim await behandelt
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (run !== scanRun) return stream.getTracks().forEach((track) => track.stop());
    scanStream = stream;
    const video = $("scan-video");
    video.srcObject = stream;
    await video.play();
    const detector = await detectorReady;
    if (run !== scanRun) return;
    $("scan-status").textContent = "Halte den Barcode auf der Buchrückseite in den Rahmen.";
    while (run === scanRun) {
      const isbn = bookIsbn(await detector.detect(video));
      if (run !== scanRun) return;
      if (isbn) return finishScan(isbn);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  } catch (err) {
    if (run !== scanRun) return;
    if (scanStream) scanStream.getTracks().forEach((track) => track.stop());
    scanStream = null;
    $("scan-view").hidden = true;
    $("scan-status").textContent =
      err.name === "NotAllowedError"
        ? "Kein Zugriff auf die Kamera. Erlaube ihn in den Einstellungen oder nimm ein Foto vom Barcode auf."
        : "Die Live-Kamera klappt gerade nicht. Nimm ein Foto vom Barcode auf oder tippe die ISBN oben ein.";
  }
}

async function scanFromPhoto(file) {
  const run = scanRun;
  $("scan-status").textContent = "Foto wird gelesen …";
  try {
    const detector = await loadScanner();
    const isbn = bookIsbn(await detector.detect(file));
    if (run !== scanRun) return;
    if (isbn) return finishScan(isbn);
    $("scan-status").textContent = "Keinen ISBN-Barcode erkannt. Versuch es näher, gerade und mit mehr Licht.";
  } catch (err) {
    if (run === scanRun) $("scan-status").textContent = "Das Foto konnte nicht gelesen werden.";
  }
}

async function finishScan(isbn) {
  stopScan();
  if (navigator.vibrate) navigator.vibrate(80);
  $("add-query").value = isbn;
  await $("add-form").onsubmit(new Event("submit", { cancelable: true }));
  if (!$("add-dialog").open || $("add-query").value !== isbn) return;
  const cards = $("add-results").children;
  if (!cards.length && $("add-status").textContent === "Keine Treffer.") {
    $("add-status").textContent = `Zur ISBN ${isbn} wurde nichts gefunden. Suche stattdessen nach Titel oder Autor:in.`;
  }
  // Genau ein Treffer in der Bibliothek: direkt das Buch öffnen
  if (cards.length === 1 && !addKind) cards[0].click();
}

$("scan-start").onclick = startScan;
$("scan-cancel").onclick = stopScan;
$("scan-photo-btn").onclick = () => $("scan-photo").click();
$("scan-photo").onchange = (event) => {
  const file = event.target.files[0];
  event.target.value = ""; // dasselbe Foto darf erneut gewählt werden
  if (file) scanFromPhoto(file);
};
$("add-dialog").addEventListener("close", stopScan);
$("add-form").addEventListener("submit", stopScan);
document.addEventListener("visibilitychange", () => { if (document.hidden && scanStream) stopScan(); });

$("lib-sort").onchange = (event) => {
  libSort = event.target.value;
  renderLists(libBooks, libReadOnly);
};

$("lib-search").oninput = (event) => {
  libQuery = event.target.value;
  renderLists(libBooks, libReadOnly);
};

// ---------- Startseite ----------

let homeBookId = null;

function todayLocal() {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// Darstellung des aktuellen Buchs: groß oder kompakt (pro Gerät gemerkt)
let heroCompact = false;
try {
  heroCompact = localStorage.getItem("coread-hero-compact") === "1";
} catch (e) {}
function setHeroCompact(value) {
  heroCompact = value;
  try {
    localStorage.setItem("coread-hero-compact", value ? "1" : "0");
  } catch (e) {}
  renderHome();
}

const PROGRESS_MODES = [
  ["page", "Seite"],
  ["chapter", "Kapitel"],
  ["percent", "%"],
];

function lastProgressMode() {
  try {
    const m = localStorage.getItem("coread-progress-mode");
    if (PROGRESS_MODES.some(([key]) => key === m)) return m;
  } catch (e) {}
  return "page";
}

// Text und Prozentwert für die Anzeige, je nach gespeicherter Variante
function progressInfo(book) {
  const e = book.entry;
  const mode = e.progressMode === "chapter" && !e.chaptersTotal ? "page" : e.progressMode || "page";
  if (mode === "chapter") {
    const ch = e.progressChapter || 0;
    if (e.chaptersTotal) {
      const pct = Math.min(100, Math.round((ch / e.chaptersTotal) * 100));
      return { pct, text: `Kapitel ${ch} von ${e.chaptersTotal} · ${pct} %` };
    }
    return { pct: 0, text: `Kapitel ${ch}` };
  }
  if (mode === "percent") {
    const pct = Math.min(100, e.progressPercent || 0);
    return { pct, text: `${pct} %` };
  }
  const page = e.progress || 0;
  const pct = book.pages ? Math.min(100, Math.round((page / book.pages) * 100)) : null;
  return { pct: pct || 0, text: pct != null ? `Seite ${page} von ${book.pages} · ${pct} %` : `Seite ${page}` };
}

// Fortschritt eintragen (Seite / Kapitel / Prozent): wird auf der Startseite und im BookClub genutzt
function buildProgressForm(book, opts = {}) {
  const e = book.entry;
  // Eingabe: Variante wählen (Seite / Kapitel / Prozent), Wert eintragen
  // "Kapitel" gibt es nur, wenn die Kapitelzahl des Buchs bekannt ist (im Buch eingetragen)
  const modes = PROGRESS_MODES.filter(([key]) => key !== "chapter" || e.chaptersTotal);
  let mode = e.progressMode || lastProgressMode();
  if (!modes.some(([key]) => key === mode)) mode = "page";
  const input = el("input", { type: "number", min: "0", step: "1" });
  const unit = el("span", { className: "progress-unit" });
  // Ohne bekannte Seitenzahl kann kein Balken berechnet werden: Gesamtzahl hier eintragen
  const pagesTotalInput = el("input", { type: "number", min: "1", step: "1", placeholder: "Seiten gesamt", className: "pages-total" });
  pagesTotalInput.setAttribute("aria-label", "Seitenzahl des Buchs");
  const modeSelect = el("select", { className: "mode-select" }, ...modes.map(([key, label]) => el("option", { value: key }, label)));
  modeSelect.setAttribute("aria-label", "Fortschritt angeben in");
  modeSelect.onchange = () => {
    mode = modeSelect.value;
    renderForm();
  };
  // Kompakte Karte: Eingabefeld für die Seitenzahl erst nach Tippen auf "Seitenzahl ergänzen" zeigen (beide Karten bleiben gleich hoch)
  let totalShown = !opts.collapseTotal;
  const totalToggle = el("button", { className: "link-btn", type: "button" }, "Seitenzahl ergänzen");
  totalToggle.onclick = () => {
    totalShown = true;
    totalToggle.hidden = true;
    renderForm();
    pagesTotalInput.focus();
  };
  function renderForm() {
    modeSelect.value = mode;
    pagesTotalInput.hidden = !(mode === "page" && !book.pages && totalShown);
    totalToggle.hidden = totalShown || !!book.pages || mode !== "page";
    input.removeAttribute("max");
    if (mode === "page") {
      input.value = e.progress != null ? e.progress : "";
      if (book.pages) input.max = String(book.pages);
      input.setAttribute("aria-label", "Aktuelle Seite");
      unit.textContent = "";
    } else if (mode === "chapter") {
      input.value = e.progressChapter != null ? e.progressChapter : "";
      input.max = String(e.chaptersTotal);
      input.setAttribute("aria-label", "Aktuelles Kapitel");
      unit.textContent = "";
    } else {
      input.value = e.progressPercent != null ? e.progressPercent : "";
      input.max = "100";
      input.setAttribute("aria-label", "Fortschritt in Prozent");
      unit.textContent = "%";
    }
  }
  renderForm();

  const msg = el("div", { className: "meta", role: "status" });
  const saveBtn = el("button", { className: "btn", type: "button" }, "Update");
  saveBtn.onclick = async () => {
    if (input.value === "") return;
    const value = Math.max(0, Math.round(Number(input.value)));
    const fields = { progressMode: mode };
    if (mode === "page") {
      fields.progress = value;
      if (!book.pages && pagesTotalInput.value !== "") fields.pagesTotal = Math.max(1, Math.round(Number(pagesTotalInput.value)));
    } else if (mode === "chapter") {
      fields.progressChapter = Math.min(value, e.chaptersTotal);
    } else {
      fields.progressPercent = Math.min(100, value);
      if (book.pages) fields.progress = Math.round((fields.progressPercent / 100) * book.pages); // Seitenzahl mitführen
    }
    saveBtn.disabled = true;
    try {
      await saveEntry(book, { ...e, ...fields });
      try {
        const before = Number(e.progress) || 0;
        const after = fields.progress != null ? Number(fields.progress) : before;
        logReadingPages(mode === "chapter" ? 0 : Math.max(0, after - before), true); // jedes Update markiert den Tag
      } catch (err) {}
      try {
        localStorage.setItem("coread-progress-mode", mode);
      } catch (err) {}
      await opts.onSaved();
    } catch (err) {
      msg.textContent = "Speichern hat nicht geklappt: " + err.message;
      saveBtn.disabled = false;
    }
  };
  if (opts.compact) saveBtn.classList.add("small");

  const form = el("div", { className: "progress-form" }, el("div", { className: "progress-input" }, modeSelect, input, unit, pagesTotalInput, saveBtn, ...(opts.extra ? [opts.extra] : [])));
  return { form, msg, totalToggle };
}

function heroCard(book) {
  const e = book.entry;
  const info = progressInfo(book);
  const compact = heroCompact;

  const fill = el("div", { className: "bar-fill" });
  fill.style.width = info.pct + "%";
  const bar = el("div", { className: "bar" }, fill);
  const progressText = el("div", { className: "progress-text" }, info.text);

  // Schnelle Notiz zum aktuellen Buch (nur für mich): kompakt als kleines Icon oben, in der großen Ansicht als Knopf neben "Update"
  const noteSvg = (n) =>
    `<svg viewBox="0 0 24 24" width="${n}" height="${n}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4"/><path d="M14 3l5 5v2"/><path d="M14 3v5h5"/><path d="M8 12h4M8 16h2"/><path d="M13.5 20.5l.6-2.4 5.6-5.6a1.4 1.4 0 0 1 2 2l-5.6 5.6z"/></svg>`;
  const noteBtn = compact ? el("button", { className: "hero-toggle hero-note", type: "button" }) : el("button", { className: "btn secondary note-big", type: "button" });
  noteBtn.innerHTML = compact ? noteSvg(20) : noteSvg(24);
  noteBtn.setAttribute("aria-label", "Notiz zu diesem Buch");
  noteBtn.title = "Notiz";
  noteBtn.onclick = () => {
    const cur = myLibrary.find((b) => b.id === book.id) || book;
    $("detail-content").replaceChildren(el("div", { className: "detail notes-mode" }, el("h2", {}, cur.title), el("div", { className: "author" }, cur.authors.join(", ")), notesSection(cur)));
    if (!$("detail").open) $("detail").showModal();
  };

  const { form, msg, totalToggle } = buildProgressForm(book, {
    compact,
    extra: compact ? null : noteBtn,
    collapseTotal: compact,
    onSaved: async () => {
      const before = currentPage(book);
      homeBookId = book.id;
      await reloadMyLibrary();
      renderHome();
      if (isBuddyBook(book.id)) checkBuddyUnlocks(book.id, before);
    },
  });

  if (compact) progressText.append(" ", totalToggle);

  const toggle = el("button", { className: "hero-toggle", type: "button" });
  toggle.innerHTML = compact
    ? '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9l7 7 7-7"/></svg>'
    : '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 15l7-7 7 7"/></svg>';
  toggle.setAttribute("aria-label", compact ? "Aktuelles Buch groß anzeigen" : "Aktuelles Buch kompakt anzeigen");
  toggle.onclick = () => setHeroCompact(!heroCompact);
  const labelRow = el("div", { className: "hero-top" }, el("div", { className: "hero-label" }, "Ich lese gerade"), el("div", { className: "hero-tools" }, ...(compact ? [noteBtn] : []), toggle));

  // Cover antippen öffnet die Details
  const cover = el("div", { className: "hero-cover tappable" }, coverElement(book));
  cover.setAttribute("role", "button");
  cover.setAttribute("aria-label", `Details zu ${book.title}`);
  cover.onclick = () => showDetail(book);

  // Buch direkt von der Startseite als gelesen abschließen (bei 100 % hervorgehoben)
  const finishBtn = el("button", { className: "btn finish-btn" + (info.pct >= 100 ? " ready" : " secondary"), type: "button" }, "Als gelesen abschließen");
  finishBtn.onclick = async () => {
    finishBtn.disabled = true;
    partyHold = true;
    try {
      await saveEntry(book, { ...e, status: "read", finishedAt: e.finishedAt || todayLocal(), startedAt: e.startedAt || null, progress: null });
      await reloadMyLibrary();
      renderLibrary();
      renderHome();
      openFinishDialog(myLibrary.find((b) => b.id === book.id), { status: e.status, finishedAt: e.finishedAt || null, progress: e.progress == null ? null : e.progress });
    } catch (err) {
      partyHold = false;
      msg.textContent = "Abschließen hat nicht geklappt: " + err.message;
      finishBtn.disabled = false;
    }
  };

  // Knopf erst ab 90 %, damit man ihn nicht versehentlich antippt
  const showFinish = info.pct >= 90;
  const authors = el("div", { className: "author" }, book.authors.join(", "));
  const body = compact
    ? el("div", { className: "hero-info" + (showFinish ? " has-finish" : "") }, labelRow, el("div", { className: "hero-title-btn" }, book.title), authors, bar, progressText, ...(info.pct >= 100 ? [] : [form]), msg, ...(showFinish ? [finishBtn] : []))
    : el("div", { className: "hero-info" }, labelRow, el("h2", {}, book.title), authors, bar, progressText, form, msg, ...(showFinish ? [finishBtn] : []));
  return el("div", { className: compact ? "hero compact" : "hero" }, cover, body);
}

// ---------- Meilenstein: Zeitraum + Anzahl Bücher ----------

let goals = [];

async function loadGoals() {
  const { data, error } = await sb
    .from("reading_goals")
    .select("id, period_start, period_end, target")
    .eq("user_id", me.id)
    .order("created_at", { ascending: false });
  goals = error ? [] : data; // ohne Migration 012 einfach kein Meilenstein
}

// Meilenstein, der heute gilt (neuester zuerst)
function activeGoal() {
  const today = todayLocal();
  return goals.find((g) => g.period_start <= today && today <= g.period_end) || null;
}

function booksReadBetween(start, end) {
  return myLibrary.filter(
    (b) => b.entry.status === "read" && b.entry.finishedAt && b.entry.finishedAt >= start && b.entry.finishedAt <= end
  );
}

function goalLabel(goal) {
  const y = goal.period_start.slice(0, 4);
  if (goal.period_start === `${y}-01-01` && goal.period_end === `${y}-12-31`) return `Gelesen ${y}`;
  return `Gelesen ${formatDate(goal.period_start)} – ${formatDate(goal.period_end)}`;
}

// ---------- Konfetti, wenn der Meilenstein erreicht ist ----------

// Pro Meilenstein nur einmal feiern (pro Gerät gemerkt); neues Ziel oder neuer Zeitraum = neue Feier
const partied = new Set();
// Solange das "Buch abgeschlossen"-Fenster offen ist, wird noch nicht gefeiert
let partyHold = false;

function releaseParty() {
  partyHold = false;
  checkGoalParty(true);
}

function checkGoalParty(fromFinish = false) {
  if (partyHold) return;
  const goal = me && activeGoal();
  if (!goal) return;
  const done = booksReadBetween(goal.period_start, goal.period_end);
  const reached = done.length >= goal.target;
  // Halbzeit: nur im Moment des Überschreitens (aufgerundet, bei 13 also genau mit dem 7. Buch), nie rückwirkend beim Öffnen der App
  const half = fromFinish && goal.target >= 2 && !reached && done.length === Math.ceil(goal.target / 2);
  if (!reached && !half) return;
  const key = `coread-${reached ? "party" : "half"}:${goal.id}:${goal.target}:${goal.period_start}:${goal.period_end}`;
  if (partied.has(key)) return;
  partied.add(key);
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch (e) {}
  if (reached) startParty(goal.target);
  else startHalfway(done, goal.target);
}

// Vollflächige Feier mit Konfetti; slides = Liste von Elementen, "Weiter" blättert, am Ende schließt es
function showParty(slides, lastLabel, confettiMs) {
  // Erst nach dem Startbild und nach einem gerade aufgehenden Fenster, damit das Konfetti ganz oben liegt
  const splash = $("splash");
  if (splash && !splash.hidden && splash.isConnected) return setTimeout(() => showParty(slides, lastLabel, confettiMs), 500);
  setTimeout(() => {
    const canvas = el("canvas", { className: "party-canvas" });
    const ok = el("button", { className: "btn", type: "button" });
    const dots = el("div", { className: "party-dots" }, ...slides.map(() => el("span", {})));
    const foot = el("div", { className: "party-foot" }, ...(slides.length > 1 ? [dots] : []), ok);
    const layer = el("div", { className: "party" }, canvas, ...slides, foot);
    layer.setAttribute("role", "status");
    let at = 0;
    const paint = () => {
      slides.forEach((sl, k) => (sl.hidden = k !== at));
      [...dots.children].forEach((d, k) => d.classList.toggle("on", k === at));
      ok.textContent = at === slides.length - 1 ? lastLabel : "Weiter";
    };
    paint();
    document.body.append(layer);
    // "popover" hebt die Ebene auch über geöffnete Fenster (ältere Geräte: nur z-index)
    if (layer.showPopover) {
      layer.popover = "manual";
      layer.showPopover();
    }
    ok.onclick = () => {
      if (at < slides.length - 1) {
        at++;
        paint();
      } else layer.remove();
    };
    setTimeout(() => canvas.remove(), confettiMs + 500);
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) rainConfetti(canvas, confettiMs);
  }, 400);
}

// Vollbild-Story im Farbton des gewählten Layouts. slides = [{ tone, nodes: [...], cta?, secondary? }]
function showStory(slides) {
  const splash = $("splash");
  if (splash && !splash.hidden && splash.isConnected) return setTimeout(() => showStory(slides), 500);
  let at = 0;
  const layer = el("div", { className: "story" });
  const bars = el("div", { className: "story-bars" }, ...slides.map(() => el("span", {}, el("i", {}))));
  const close = el("button", { className: "story-x", type: "button", "aria-label": "Schließen" }, "×");
  const stage = el("div", { className: "story-stage" });
  const foot = el("div", { className: "story-foot" });
  const end = () => layer.remove();
  close.onclick = () => { end(); const f = slides[at].onClose; if (f) f(); };
  const paint = () => {
    const sl = slides[at];
    layer.className = "story tone-" + sl.tone;
    [...bars.children].forEach((b, k) => b.classList.toggle("on", k <= at));
    stage.replaceChildren(el("div", { className: "story-slide" + (sl.lively ? " lively" : "") }, ...sl.nodes));
    layer.querySelectorAll(".story-spark, .story-confetti").forEach((n) => n.remove());
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    stage.querySelectorAll("[data-count]").forEach((n) => countUp(n, calm));
    if (!calm && sl.sparkle) addSparkles(layer);
    if (!calm && sl.confetti) {
      const c = el("canvas", { className: "story-confetti" });
      layer.append(c);
      setTimeout(() => c.remove(), sl.confetti + 500);
      rainConfetti(c, sl.confetti);
    }
    foot.replaceChildren();
    if (sl.cta) {
      const b = el("button", { className: "story-btn", type: "button" }, sl.cta.label);
      b.onclick = async () => { if ((await sl.cta.onclick(b)) !== false) end(); };
      foot.append(b);
    }
    if (sl.secondary) {
      const l = el("button", { className: "story-link", type: "button" }, sl.secondary.label);
      l.onclick = async () => { if ((await sl.secondary.onclick(l)) !== false) end(); };
      foot.append(l);
    }
    if (!sl.cta && at < slides.length - 1) foot.append(el("div", { className: "story-hint" }, "Tippen zum Weiterblättern"));
  };
  const go = (d) => {
    const n = at + d;
    if (n < 0 || n >= slides.length) return;
    at = n;
    paint();
  };
  layer.addEventListener("click", (e) => {
    if (e.target.closest("button, input, a")) return;
    go(e.clientX < window.innerWidth * 0.3 ? -1 : 1);
  });
  let x0 = null;
  layer.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  layer.addEventListener("touchend", (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 60) { layer._swiped = true; go(dx < 0 ? 1 : -1); setTimeout(() => (layer._swiped = false), 50); }
  }, { passive: true });
  layer.addEventListener("click", (e) => { if (layer._swiped) e.stopPropagation(); }, true);
  layer.append(...(slides.length > 1 ? [bars] : []), close, stage, foot);
  paint();
  document.body.append(layer);
  if (layer.showPopover) {
    layer.popover = "manual";
    layer.showPopover();
  }
}
const storyP = (cls, text) => el("p", { className: cls }, text);

// Zahl, die beim Erscheinen hochzählt (Wert steht in data-count)
function numNode(n, cls, extra = "") {
  const node = el("div", { className: cls });
  node.setAttribute("data-count", String(n));
  if (extra) node.setAttribute("style", extra);
  node.textContent = Number(n).toLocaleString("de-DE");
  return node;
}
function countUp(node, calm) {
  const to = Number(node.getAttribute("data-count"));
  const show = (v) => (node.textContent = Math.round(v).toLocaleString("de-DE"));
  if (calm || !(to > 0)) return show(to);
  const t0 = performance.now(), dur = 1100;
  show(0);
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    show(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1 && node.isConnected) requestAnimationFrame(tick);
    else show(to);
  };
  requestAnimationFrame(tick);
}
function addSparkles(layer) {
  for (let i = 0; i < 16; i++) {
    const st = el("span", { className: "story-spark" }, i % 3 ? "✦" : "✧");
    st.style.cssText = `left:${Math.random() * 94}%;top:${6 + Math.random() * 84}%;font-size:${10 + Math.random() * 22}px;animation-delay:${(Math.random() * 2.4).toFixed(2)}s;animation-duration:${(1.6 + Math.random() * 1.8).toFixed(2)}s`;
    layer.prepend(st);
  }
}
// ---------- Weihnachtsscreen (Testversion, nur über die Einstellungen) ----------
let giftPending = false; // gesetzt, solange das Buch aus dem Weihnachtsscreen noch eingetragen wird
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
const GIFT_SVG = '<svg viewBox="0 0 24 24" width="76" height="76" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/></svg>';

let giftBooks = []; // Bücher, die in diesem Durchgang als Geschenk eingetragen wurden
function startGift() {
  giftBooks = [];
  const icon = el("div", { className: "story-icon" });
  icon.innerHTML = GIFT_SVG;
  const title = el("div", { className: "story-title" }, "Ein neues", el("br", {}), "Buch zu Weihnachten erhalten?");
  showStory([
    {
      tone: "accent",
      nodes: [icon, title, storyP("story-line", "Trage jetzt dein neues Buch ein!")],
      cta: { label: "Buch eintragen", onclick: () => { giftPending = true; setTimeout(() => $("lib-add").click(), 50); } },
      secondary: { label: "Nichts bekommen", onclick: () => lsSet("coread-gift-done", "1") },
    },
  ]);
}

// Beim App-Start vom 26. bis 31.12. einmal pro Tag, bis das Geschenk eingetragen oder "Nichts bekommen" gewählt wurde
// ---------- Jahresrückblick (28.–31.12.) und Ausblick 2027 (1.–4.1.) ----------
const RECAP_YEAR = "2026";
const GOAL_YEAR = "2027";
const RECAP_FROM = "2026-12-28", RECAP_TO = "2026-12-31";
const GIFT_FROM = "2026-12-26", GIFT_TO = "2026-12-27";
const OUTLOOK_FROM = "2027-01-01", OUTLOOK_TO = "2027-01-04";
const RECAP_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2-2a2 2 0 0 1-2-2a2 2 0 0 1-2 2m0-12a2 2 0 0 1 2 2a2 2 0 0 1 2-2a2 2 0 0 1-2-2a2 2 0 0 1-2 2m-7 12a6 6 0 0 1 6-6a6 6 0 0 1-6-6a6 6 0 0 1-6 6a6 6 0 0 1 6 6"/></svg>';
const OUTLOOK_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13a8 8 0 0 1 7 7a6 6 0 0 0 3-5a9 9 0 0 0 6-8a3 3 0 0 0-3-3a9 9 0 0 0-8 6a6 6 0 0 0-5 3"/><path d="M7 14a6 6 0 0 0-3 6a6 6 0 0 0 6-3"/><circle cx="15" cy="9" r="1"/></svg>';
const GIFT_SVG_SM = GIFT_SVG.replace('width="76" height="76"', 'width="20" height="20"').replace('stroke-width="1.5"', 'stroke-width="1.7"');

// Eine Zahl wählen (für das Leseziel); gibt Knoten und Lesefunktion zurück
function numberStepper(start, min, max) {
  let v = start;
  const out = el("div", { className: "story-big" }, String(v));
  const mk = (label, d) => {
    const b = el("button", { className: "story-step", type: "button", "aria-label": d < 0 ? "weniger" : "mehr" }, label);
    b.onclick = () => { v = Math.max(min, Math.min(max, v + d)); out.textContent = String(v); };
    return b;
  };
  return { node: el("div", { className: "story-stepper" }, mk("–", -1), out, mk("+", 1)), value: () => v };
}

function has2027Goal() {
  return goals.some((g) => g.period_start <= `${GOAL_YEAR}-12-31` && g.period_end >= `${GOAL_YEAR}-01-01`);
}

// Slide zum Eintragen des Leseziels (Anzahl Bücher für das ganze Jahr)
function goalSlide(defaultN) {
  const st = numberStepper(defaultN, 1, 300);
  const msg = el("p", { className: "story-line", role: "status" });
  return {
    tone: "accent",
    nodes: [storyP("story-small", `Ausblick ${GOAL_YEAR}`), el("div", { className: "story-title" }, "Wie viele Bücher", el("br", {}), "möchtest du lesen?"), st.node, msg],
    cta: {
      label: "Ziel speichern",
      onclick: async (btn) => {
        btn.disabled = true;
        // Gibt es für 2027 schon ein Ziel (z. B. von Hand in der Kachel eingetragen), wird es aktualisiert statt doppelt angelegt
        const have = goals.find((g) => g.period_start === `${GOAL_YEAR}-01-01` && g.period_end === `${GOAL_YEAR}-12-31`);
        const { error } = have
          ? await sb.from("reading_goals").update({ target: st.value() }).eq("id", have.id)
          : await sb.from("reading_goals").insert({ period_start: `${GOAL_YEAR}-01-01`, period_end: `${GOAL_YEAR}-12-31`, target: st.value() });
        if (error) {
          msg.textContent = "Speichern hat nicht geklappt: " + error.message;
          btn.disabled = false;
          return false;
        }
        await loadGoals();
        renderHome();
      },
    },
    secondary: { label: "Später", onclick: () => {} },
  };
}

function startOutlook() {
  const n = booksReadIn(RECAP_YEAR).length;
  showStory([goalSlide(Math.max(12, Math.ceil(n / 5) * 5))]);
}

// Foto der Autorin über Wikipedia (im Gerät gemerkt); ohne Treffer gibt es einen Kreis mit Initialen
const AUTHOR_PHOTOS = { "kristina ohlsson": "assets/authors/kristina-ohlsson.jpg", "sarah j. maas": "assets/authors/sarah-j-maas.jpg" };
async function authorPhoto(name) {
  const local = AUTHOR_PHOTOS[name.trim().toLowerCase()];
  if (local) return local;
  const key = "coread-authimg-" + name;
  const cached = lsGet(key);
  if (cached !== null) return cached;
  let url = "";
  const find = async () => {
    for (const lang of ["de", "en"]) {
      try {
        const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g, "_"))}?redirect=true`);
        if (!res.ok) continue;
        const j = await res.json();
        const text = ((j.description || "") + " " + (j.extract || "").slice(0, 300)).toLowerCase();
        if (j.type === "standard" && j.thumbnail && /schriftsteller|autorin|autor\b|writer|author|novelist|romancier/.test(text)) return j.thumbnail.source;
      } catch (e) {}
    }
    return "";
  };
  url = await Promise.race([find(), new Promise((r) => setTimeout(() => r(null), 4000))]);
  if (url === null) return ""; // zu langsam: nicht merken, beim nächsten Mal neu versuchen
  lsSet(key, url);
  return url;
}

function authorCircle(name, url) {
  const initials = name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
  const ph = () => el("div", { className: "story-photo ph" }, initials);
  if (!url) return ph();
  const img = el("img", { className: "story-photo", src: url, alt: name });
  img.onerror = () => img.replaceWith(ph());
  return img;
}

// Jahresrückblick aus der eigenen Bibliothek (zählt das Datum "Beendet am")
async function buildRecap(fv = false) {
  const tp = false; // Texte immer in der Du-Form, wie sie die Person selbst sieht (auch in der Vorschau der Freundin)
  const myNick = (me.display_name || "").split(" ")[0] || "Lindi";
  const lib = fv ? buddy.friendLib || [] : myLibrary;
  const books = booksReadIn(RECAP_YEAR, lib);
  if (!books.length) return null;
  const name = fv ? friendNick || "Deine Freundin" : (me.display_name || "").split(" ")[0];
  const pages = books.reduce((sum, b) => sum + (Number(b.pages) || 0), 0);
  const months = new Array(12).fill(0);
  for (const b of books) months[Number(b.entry.finishedAt.slice(5, 7)) - 1]++;
  const bestMonth = months.indexOf(Math.max(...months));
  const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const slides = [];
  slides.push({ tone: "primary", sparkle: true, confetti: 2600, nodes: [storyP("story-small", tp ? `Das Lesejahr von ${name}` : "Dein Lesejahr"), el("div", { className: "story-big shine" }, RECAP_YEAR), el("div", { className: "story-title" }, tp ? "Bereit für den" : "Bereit für deinen", el("br", {}), "Rückblick?"), storyP("story-line", tp ? `Das war ${name}s Jahr in Büchern.` : `${name ? name + ", das" : "Das"} war dein Jahr in Büchern.`)] });
  slides.push({
    tone: "card",
    nodes: [storyP("story-small", tp ? `${name} hat dieses Jahr` : "Du hast dieses Jahr"), numNode(books.length, "story-big"), storyP("story-title", books.length === 1 ? "Buch gelesen" : "Bücher gelesen"), storyP("story-line", `${tp ? "Der beste" : "Dein bester"} Lesemonat war: ${MONTHS[bestMonth]}.`)],
  });
  if (pages > 0) {
    const withPages = books.filter((b) => Number(b.pages) > 0).length;
    slides.push({
      tone: "accent",
      nodes: [storyP("story-small", tp ? `Wow! ${name} hat insgesamt` : "Wow! Du hast insgesamt"), numNode(pages, "story-big", "font-size:clamp(3.4rem,20vw,5.6rem)"), storyP("story-title", "Seiten gelesen!"), storyP("story-line", `Im Schnitt ${Math.round(pages / withPages).toLocaleString("de-DE")} Seiten pro Buch.`)],
    });
  }
  const top = books.filter((b) => Number(b.entry.rating) > 0).sort((x, y) => Number(y.entry.rating) - Number(x.entry.rating) || (x.entry.finishedAt < y.entry.finishedAt ? -1 : 1)).slice(0, 3);
  if (top.length) {
    slides.push({
      tone: "bg",
      nodes: [storyP("story-small", top.length === 1 ? (tp ? "Highlight" : "Dein Highlight") : tp ? `Top ${top.length} von ${name}` : `Deine Top ${top.length}`), el("div", { className: "story-top" }, ...top.map((b, i) => el("div", { className: "story-top-i" }, el("span", { className: "story-rank-n" }, String(i + 1)), el("div", { className: "story-top-c" }, coverElement(b)), el("small", {}, starNode(Number(b.entry.rating), "★")))))],
    });
  }
  const genres = new Map();
  for (const b of books) for (const g of b.entry.genres || []) genres.set(g, (genres.get(g) || 0) + 1);
  const topGenre = [...genres.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topGenre) {
    const share = Math.round((topGenre[1] / books.length) * 100);
    slides.push({ tone: "card", nodes: [storyP("story-small", tp ? `Genre von ${name}` : "Dein Genre"), el("div", { className: "story-title big" }, topGenre[0]), storyP("story-line", `${share} % ${tp ? "der" : "deiner"} Bücher.`)] });
  }
  const authors = new Map();
  for (const b of books) for (const a of (b.authors || []).slice(0, 1)) authors.set(a, (authors.get(a) || 0) + 1);
  const topAuthor = [...authors.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topAuthor && topAuthor[1] >= 2) {
    const photo = await authorPhoto(topAuthor[0]);
    slides.authorPhoto = photo;
    slides.push({ tone: "primary", nodes: [storyP("story-small", "Am meisten gelesen von"), authorCircle(topAuthor[0], photo), el("div", { className: "story-title" }, topAuthor[0]), storyP("story-line", `${topAuthor[1]} Bücher in diesem Jahr.`)] });
  }
  const shared = (buddy.reads || []).filter((r) => r.status === "done" && [myLibrary, buddy.friendLib || []].some((lib) => { const l = libOf(lib, r.book); return l && l.entry && l.entry.finishedAt && l.entry.finishedAt.startsWith(RECAP_YEAR); }));
  if (shared.length) {
    slides.push({
      tone: "accent",
      nodes: [storyP("story-small", `Du und ${(fv ? myNick : friendNick) || "deine Freundin"}`), numNode(shared.length, "story-big"), storyP("story-title", shared.length === 1 ? "Buddy Read" : "Buddy Reads"), ...shared.slice(0, 3).map((r) => storyP("story-line", r.book.title))],
    });
  }
  const data = { title: "MEIN LESEJAHR", fv: false, name, books, pages, top, topGenre, topAuthor: topAuthor && topAuthor[1] >= 2 ? topAuthor : null, authorPhoto: slides.authorPhoto, sharedCount: shared.length, bestMonth: MONTHS[bestMonth], sharedTitles: shared.slice(0, 3).map((r) => r.book.title), friendNick: fv ? myNick : friendNick };
  const saveMsg = el("p", { className: "story-line", role: "status", style: "font-size:.9rem;margin-top:6px" });
  const saveBtn = el("button", { className: "story-save", type: "button" }, el("span", { className: "story-save-ic" }), el("span", { className: "story-save-t" }, "Rückblick als Video"));
  saveBtn.firstChild.innerHTML = SAVE_SVG;
  const saveText = saveBtn.lastChild;
  let videoFile = null;
  saveBtn.onclick = async (e) => {
    e.stopPropagation();
    if (videoFile) {
      // zweiter Tipp: speichern/teilen (braucht eine frische Berührung, deshalb getrennt vom Erstellen)
      let why = "";
      try {
        await navigator.share({ files: [videoFile], title: `Mein Lesejahr ${RECAP_YEAR}` });
        saveMsg.textContent = "Gesichert.";
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
        why = err ? `${err.name || "Fehler"}: ${err.message || ""}` : "nicht verfügbar";
      }
      saveMsg.textContent = `Teilen geht hier nicht (${why}). `;
      const url = URL.createObjectURL(videoFile);
      const a = document.createElement("a");
      a.href = url; a.download = videoFile.name;
      document.body.append(a); a.click(); a.remove();
      return;
    }
    if (saveBtn.disabled) return;
    saveBtn.disabled = true;
    saveText.textContent = "Video wird erstellt …";
    try {
      videoFile = await recordRecapVideo(data, (k) => (saveMsg.textContent = `${Math.round(k * 100)} % – bitte die App geöffnet lassen`));
      saveText.textContent = "Video speichern";
      saveMsg.textContent = `Fertig (${(videoFile.size / 1048576).toFixed(1)} MB, ${videoFile.type.split("/")[1]}). Tippe auf „Video speichern“.`;
    } catch (err) {
      saveText.textContent = "Rückblick als Video";
      saveMsg.textContent = "Das hat nicht geklappt: " + err.message;
    }
    saveBtn.disabled = false;
  };
  slides.push({
    tone: "primary", sparkle: true, confetti: 3500,
    nodes: [storyP("story-small", `Das war ${RECAP_YEAR}`), el("div", { className: "story-title" }, "Schauen wir, was", el("br", {}), `${GOAL_YEAR} bringt!`), storyP("story-line", "Einen guten Rutsch ins neue Jahr!"), saveBtn, saveMsg],
    cta: { label: "Fertig", onclick: () => {} },
  });
  slides.forEach((x) => (x.lively = true));
  return { slides, data };
}

const SAVE_SVG = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M5 20h14"/></svg>';

const loadImg = (src, cors) => new Promise((resolve) => {
  const im = new Image();
  if (cors) im.crossOrigin = "anonymous";
  im.onload = () => resolve(im);
  im.onerror = () => resolve(null);
  setTimeout(() => resolve(null), 5000);
  im.src = src;
});

// ---------- Rückblick als Video (alle Folien, mit Animation), im Gerät aufgenommen ----------
function videoSlides(d) {
  const fv = d.fv, name = d.name;
  const V = [];
  V.push({ tone: "primary", sparkle: true, confetti: true, dur: 3.4, items: [{ k: "small", t: fv ? `Das Lesejahr von ${name}` : "Dein Lesejahr" }, { k: "big", t: RECAP_YEAR, size: 210 }, { k: "title", t: fv ? "Bereit für den\nRückblick?" : "Bereit für deinen\nRückblick?" }] });
  V.push({ tone: "card", dur: 3.4, items: [{ k: "small", t: fv ? `${name} hat dieses Jahr` : "Du hast dieses Jahr" }, { k: "big", n: d.books.length, size: 220 }, { k: "title", t: d.books.length === 1 ? "Buch gelesen" : "Bücher gelesen" }, { k: "line", t: `${fv ? "Der beste" : "Dein bester"} Lesemonat war: ${d.bestMonth}.` }] });
  if (d.pages > 0) {
    const withPages = d.books.filter((b) => Number(b.pages) > 0).length;
    V.push({ tone: "accent", dur: 3.6, items: [{ k: "small", t: fv ? `Wow! ${name} hat insgesamt` : "Wow! Du hast insgesamt" }, { k: "big", n: d.pages, size: 170 }, { k: "title", t: "Seiten gelesen!" }, { k: "line", t: `Im Schnitt ${Math.round(d.pages / withPages).toLocaleString("de-DE")} Seiten pro Buch.` }] });
  }
  if (d.top.length) V.push({ tone: "bg", dur: 4, items: [{ k: "small", t: d.top.length === 1 ? (fv ? "Highlight" : "Dein Highlight") : fv ? `Top ${d.top.length} von ${name}` : `Deine Top ${d.top.length}` }, { k: "covers", books: d.top }] });
  if (d.topGenre) V.push({ tone: "card", dur: 3.2, items: [{ k: "small", t: fv ? `Genre von ${name}` : "Dein Genre" }, { k: "title", t: d.topGenre[0], size: 92, hi: true }, { k: "line", t: `${Math.round((d.topGenre[1] / d.books.length) * 100)} % ${fv ? "der" : "deiner"} Bücher.` }] });
  if (d.topAuthor) V.push({ tone: "primary", dur: 3.6, items: [{ k: "small", t: "Am meisten gelesen von" }, { k: "photo", src: d.authorPhoto, name: d.topAuthor[0] }, { k: "title", t: d.topAuthor[0] }, { k: "line", t: `${d.topAuthor[1]} Bücher in diesem Jahr.` }] });
  if (d.sharedCount) V.push({ tone: "accent", dur: 3.6, items: [{ k: "small", t: fv ? `${name} und du` : `Du und ${d.friendNick || "deine Freundin"}` }, { k: "big", n: d.sharedCount, size: 200 }, { k: "title", t: d.sharedCount === 1 ? "Buddy Read" : "Buddy Reads" }, ...d.sharedTitles.map((t) => ({ k: "line", t }))] });
  V.push({ tone: "primary", sparkle: true, confetti: true, dur: 4.6, items: [{ k: "small", t: `Das war ${RECAP_YEAR}` }, { k: "title", t: `Schauen wir, was\n${GOAL_YEAR} bringt!`, size: 64 }, { k: "line", t: "Einen guten Rutsch ins neue Jahr!" }] });
  return V;
}

async function recordRecapVideo(d, onProgress) {
  if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) throw new Error("Dieses Gerät kann kein Video aufnehmen.");
  const css = getComputedStyle(document.documentElement);
  const col = (v, f) => css.getPropertyValue(v).trim() || f;
  const TONES = {
    primary: { bg: col("--primary", "#43435f"), fg: "#f6f0e8", hi: col("--accent", "#e4bc7f") },
    accent: { bg: col("--accent", "#e4bc7f"), fg: "#2d2e34", hi: "#2d2e34" },
    card: { bg: col("--card", "#383945"), fg: col("--text", "#f3f0f7"), hi: col("--gold-text", "#e4bc7f") },
    bg: { bg: col("--bg", "#2a2b33"), fg: col("--text", "#f3f0f7"), hi: col("--gold-text", "#e4bc7f") },
  };
  const W = 720, H = 1280, FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
  const V = videoSlides(d);
  // Bilder vorab laden (Cover, Autorin); ohne Bild bleibt ein Platzhalter
  for (const sl of V) for (const it of sl.items) {
    if (it.k === "covers") it.imgs = await Promise.all(it.books.map(async (b) => { for (const u of coverCandidates(b).slice(0, 2)) { const im = await loadImg(u, true); if (im) return im; } return null; }));
    if (it.k === "photo") it.img = it.src ? await loadImg(it.src, true) : null;
  }
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const x = cv.getContext("2d");
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const outBack = (k) => { const c = 1.9; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2); };
  const outCubic = (k) => 1 - Math.pow(1 - k, 3);
  const rnd = (seed) => { let a = seed; return () => ((a = (a * 1664525 + 1013904223) % 4294967296) / 4294967296); };
  const COLORS = ["#e4bc7f", "#b1d6c2", "#8b789f", "#c9c9de", "#e58f8f", "#ffffff"];
  const star = (cx, cy, r, color, alpha) => {
    x.save(); x.globalAlpha = alpha; x.fillStyle = color; x.beginPath();
    x.moveTo(cx, cy - r); x.quadraticCurveTo(cx, cy, cx + r, cy); x.quadraticCurveTo(cx, cy, cx, cy + r); x.quadraticCurveTo(cx, cy, cx - r, cy); x.quadraticCurveTo(cx, cy, cx, cy - r); x.fill(); x.restore();
  };
  const heights = { small: 62, line: 66 };
  const itemH = (it) => (it.k === "small" ? 62 : it.k === "line" ? 66 : it.k === "big" ? (it.size || 190) + 20 : it.k === "title" ? it.t.split("\n").length * (it.size || 58) * 1.22 + 16 : it.k === "covers" ? 470 : it.k === "photo" ? 360 : 60);
  const fit = (t, px, weight, maxW) => { x.font = `${weight} ${px}px ${FONT}`; let o = t; while (x.measureText(o).width > maxW && o.length > 4) o = o.slice(0, -2); return o === t ? t : o.trim() + "…"; };
  const drawItem = (it, tone, y, t, i, k) => {
    // Eintrittsanimation: gestaffelt, mit leichtem Überschwingen
    const p = clamp((t - 0.15 * i) / 0.65), e = outBack(p), h = itemH(it);
    x.save();
    x.globalAlpha = clamp(p * 1.6);
    x.translate(W / 2, y + h / 2); x.scale(0.55 + 0.45 * e, 0.55 + 0.45 * e); x.translate(0, (1 - e) * 40); x.translate(-W / 2, -(y + h / 2));
    x.textAlign = "center"; x.textBaseline = "alphabetic";
    if (it.k === "small") { x.fillStyle = tone.fg; x.globalAlpha *= 0.85; x.font = `500 32px ${FONT}`; x.fillText(fit(it.t, 32, 500, W - 80), W / 2, y + 40); }
    else if (it.k === "big") {
      const size = it.size || 190;
      const txt = it.n != null ? Math.round(it.n * outCubic(clamp((t - 0.15 * i) / 1.2))).toLocaleString("de-DE") : it.t;
      const pulse = 1 + 0.04 * Math.sin(t * 3);
      x.translate(W / 2, y + size * 0.85); x.scale(pulse, pulse);
      x.fillStyle = tone.hi; x.font = `800 ${size}px ${FONT}`; x.fillText(txt, 0, 0);
    } else if (it.k === "title") {
      const size = it.size || 58;
      x.fillStyle = it.hi ? tone.hi : tone.fg; x.font = `800 ${size}px ${FONT}`;
      it.t.split("\n").forEach((ln, n) => x.fillText(fit(ln, size, 800, W - 70), W / 2, y + size * 1.0 + n * size * 1.22));
    } else if (it.k === "line") { x.fillStyle = tone.fg; x.globalAlpha *= 0.92; x.font = `500 34px ${FONT}`; x.fillText(fit(it.t, 34, 500, W - 80), W / 2, y + 44); }
    else if (it.k === "covers") {
      const cw = 190, ch = 285, gap = 20, n = it.books.length, left = (W - (n * cw + (n - 1) * gap)) / 2;
      it.books.forEach((b, n2) => {
        const cx = left + n2 * (cw + gap);
        x.fillStyle = tone.hi; x.font = `800 60px ${FONT}`; x.fillText(String(n2 + 1), cx + cw / 2, y + 58);
        x.save(); x.beginPath(); x.roundRect(cx, y + 80, cw, ch, 12); x.clip();
        if (it.imgs[n2]) x.drawImage(it.imgs[n2], cx, y + 80, cw, ch); else { x.fillStyle = "rgba(255,255,255,.12)"; x.fillRect(cx, y + 80, cw, ch); }
        x.restore();
        const r = Number(b.entry.rating);
        x.fillStyle = tone.hi; x.font = `600 38px ${FONT}`; x.fillText("★".repeat(Math.floor(r)) + (r % 1 ? "½" : ""), cx + cw / 2, y + 80 + ch + 56);
      });
    } else if (it.k === "photo") {
      const r = 165, cy = y + 180;
      x.save(); x.beginPath(); x.arc(W / 2, cy, r, 0, Math.PI * 2); x.clip();
      if (it.img) x.drawImage(it.img, W / 2 - r, cy - r, r * 2, r * 2); else { x.fillStyle = "rgba(255,255,255,.12)"; x.fillRect(W / 2 - r, cy - r, r * 2, r * 2); }
      x.restore();
      x.strokeStyle = tone.hi; x.lineWidth = 8; x.beginPath(); x.arc(W / 2, cy, r, 0, Math.PI * 2); x.stroke();
    }
    x.restore();
  };
  const drawFrame = (si, t) => {
    const sl = V[si], tone = TONES[sl.tone];
    x.fillStyle = tone.bg; x.fillRect(0, 0, W, H);
    if (sl.sparkle) { const r = rnd(si * 77 + 5); for (let n = 0; n < 22; n++) { const sx = r() * W, sy = r() * H, sr = 6 + r() * 16, ph = r() * 6; star(sx, sy, sr * (0.6 + 0.4 * Math.sin(t * 3 + ph)), tone.hi, clamp(0.5 + 0.5 * Math.sin(t * 3 + ph))); } }
    if (sl.confetti) { const r = rnd(si * 31 + 9); for (let n = 0; n < 70; n++) { const px = r() * W, vy = 260 + r() * 260, y0 = r() * H, rot = r() * 6 + t * (1 + r() * 3), c = COLORS[n % COLORS.length], pw = 10 + r() * 10; const py = ((y0 + vy * t) % (H + 60)) - 30; x.save(); x.translate(px, py); x.rotate(rot); x.fillStyle = c; x.fillRect(-pw / 2, -pw / 4, pw, pw / 2); x.restore(); } }
    const total = sl.items.reduce((sum, it) => sum + itemH(it), 0);
    let y = (H - total) / 2 - 10;
    sl.items.forEach((it, i) => { drawItem(it, tone, y, t, i); y += itemH(it); });
    // Fortschrittsbalken oben
    const bw = (W - 60 - (V.length - 1) * 6) / V.length;
    V.forEach((_, n) => { x.fillStyle = tone.fg; x.globalAlpha = 0.25; x.fillRect(30 + n * (bw + 6), 44, bw, 6); x.globalAlpha = 0.9; x.fillRect(30 + n * (bw + 6), 44, bw * (n < si ? 1 : n === si ? clamp(t / sl.dur) : 0), 6); x.globalAlpha = 1; });
  };
  const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
  const stream = cv.captureStream(30);
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 3500000 } : { videoBitsPerSecond: 3500000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve, reject) => { rec.onstop = resolve; rec.onerror = (e) => reject(new Error((e.error && e.error.message) || "Aufnahme fehlgeschlagen")); });
  const total = V.reduce((sum, sl) => sum + sl.dur, 0);
  drawFrame(0, 0);
  rec.start(500);
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      const el0 = (performance.now() - t0) / 1000;
      if (el0 >= total) return resolve();
      let acc = 0, si = 0;
      while (si < V.length - 1 && el0 >= acc + V[si].dur) { acc += V[si].dur; si++; }
      drawFrame(si, el0 - acc);
      if (onProgress) onProgress(el0 / total);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  drawFrame(V.length - 1, V[V.length - 1].dur);
  await new Promise((r) => setTimeout(r, 300));
  rec.stop();
  await done;
  const type = (rec.mimeType || mime || "video/mp4").split(";")[0];
  const blob = new Blob(chunks, { type });
  if (!blob.size) throw new Error("Das Video ist leer.");
  return new File([blob], `Mein-Lesejahr-${RECAP_YEAR}.${type.includes("mp4") ? "mp4" : "webm"}`, { type });
}

async function startRecap(manual = false, fv = false) {
  try { await loadBuddy(true); } catch (e) {}
  const built = await buildRecap(fv);
  const slides = built && built.slides;
  if (!slides) {
    if (manual) alert(`Für ${RECAP_YEAR} sind noch keine gelesenen Bücher mit Beendet-Datum eingetragen${fv ? " (bei " + (friendNick || "der Freundin") + ")" : ""}.`);
    return false;
  }
  showStory(slides);
  return true;
}

// Welcher Startscreen gilt heute? Der runde Button auf der Startseite zeigt immer den aktuellen.
function currentScreenKind() {
  const t = todayLocal();
  if (t >= GIFT_FROM && t <= GIFT_TO && !lsGet("coread-gift-done")) return "gift";
  if (t >= RECAP_FROM && t <= RECAP_TO) return "recap";
  if (t >= OUTLOOK_FROM && t <= OUTLOOK_TO) return "outlook";
  // Next-Read-Pop-up: nach dem einmaligen Pop-up 2 Tage lang als Button, weg sobald sortiert
  const ns = lsGet("coread-nextread-start");
  if (ns && isOwnerOfThea() && t >= ns && t <= addDaysIso(ns, 2) && nextReadOpen()) return "nextread";
  return null;
}
// ---------- Pop-up "Next Read: Reihenfolge eintragen" (nur Zaza, ab 5.1.2027) ----------
const NEXTREAD_FROM = "2027-01-05";
const NEXTREAD_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 20V4"/><path d="M4 7l3-3 3 3"/><path d="M17 4v16"/><path d="M14 17l3 3 3-3"/></svg>';
const addDaysIso = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return d.toLocaleDateString("sv-SE"); };
// Es gibt Vorschläge, und ich habe noch nicht alle einsortiert
function nextReadOpen() {
  if (!me || !buddy || !buddy.reads || !buddy.ranks) return false;
  const props = buddyProposals();
  return props.length > 0 && props.some((p) => !buddy.ranks.some((x) => x.read_id === p.id && x.user_id === me.id));
}
function startNextRead() {
  const icon = el("div", { className: "story-icon" });
  icon.innerHTML = NEXTREAD_SVG.replace('width="20" height="20"', 'width="76" height="76"').replace('stroke-width="1.7"', 'stroke-width="1.5"');
  showStory([
    {
      tone: "primary",
      nodes: [icon, el("div", { className: "story-title" }, "Euer Next Read:", el("br", {}), "Was lest ihr in 2027?"), storyP("story-line", "Bring die vorgeschlagenen Bücher in deine favorisierte Reihenfolge.")],
      cta: { label: "Reihenfolge festlegen", onclick: () => { setTimeout(() => { if (buddyProposals().length) openRankEditor(); else alert("Es gibt gerade keine Vorschläge."); }, 80); } },
      secondary: { label: "Später", onclick: () => {} },
    },
  ]);
}
const SCREEN_BTN = {
  nextread: { text: "Next Read", svg: NEXTREAD_SVG, label: "Next Read: Reihenfolge eintragen", run: () => startNextRead() },
  gift: { text: "Weihnachtsgeschenk?", svg: GIFT_SVG_SM, label: "Weihnachtsscreen öffnen", run: () => startGift() },
  recap: { text: "Rückblick 2026", svg: RECAP_SVG, label: "Jahresrückblick öffnen", run: () => startRecap(true) },
  outlook: { text: "Leseziel 2027", svg: OUTLOOK_SVG, label: "Ausblick 2027 öffnen", run: () => startOutlook() },
};
function updateHomeButton() {
  const btn = $("home-gift");
  if (!btn) return;
  const kind = me ? currentScreenKind() : null;
  btn.hidden = !kind;
  if (!kind) return;
  btn.innerHTML = SCREEN_BTN[kind].svg + `<span class="home-gift-txt">${SCREEN_BTN[kind].text}</span>`;
  btn.setAttribute("aria-label", SCREEN_BTN[kind].label);
  btn.title = SCREEN_BTN[kind].label;
  btn.onclick = SCREEN_BTN[kind].run;
}

// Beim App-Start: Weihnachtsgeschenk (26.–27.12., einmal am Tag), Jahresrückblick (28.–31.12., einmal),
// Ausblick 2027 (1.–4.1., einmal am Tag, solange noch kein Ziel eingetragen ist)
async function maybeStartScreens() {
  if (!me) return;
  if (isOwnerOfThea() && todayLocal() >= NEXTREAD_FROM) { try { await loadBuddy(true); } catch (e) {} }
  updateHomeButton();
  const today = todayLocal();
  let kind = currentScreenKind();
  // Pop-up genau einmal: beim ersten Start ab 5.1., solange etwas zu sortieren ist
  if (!kind && isOwnerOfThea() && today >= NEXTREAD_FROM && !lsGet("coread-nextread-start") && nextReadOpen()) {
    lsSet("coread-nextread-start", today);
    updateHomeButton();
    return startNextRead();
  }
  if (kind === "gift") {
    if (lsGet("coread-gift-day") === today) return;
    lsSet("coread-gift-day", today);
    startGift();
  } else if (kind === "recap") {
    if (lsGet("coread-recap-" + RECAP_YEAR)) return;
    lsSet("coread-recap-" + RECAP_YEAR, "1");
    startRecap();
  } else if (kind === "outlook") {
    if (has2027Goal() || lsGet("coread-outlook-day") === today) return;
    lsSet("coread-outlook-day", today);
    startOutlook();
  }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) updateHomeButton(); });

const coverRow = (books) => el("div", { className: "story-covers n" + Math.min(books.length, 5) }, ...books.slice(0, 5).map((b) => el("div", { className: "story-cover" }, coverElement(b))));

// Nach jedem eingetragenen Geschenk: noch eins? Sonst Frage zum Posten
function giftAdded(book) {
  if (!giftBooks.some((b) => b.id === book.id)) giftBooks.push(book);
  const n = giftBooks.length;
  showStory([
    {
      tone: "accent",
      nodes: [coverRow(giftBooks), el("div", { className: "story-title" }, "Noch ein Buch", el("br", {}), "bekommen?"), storyP("story-line", `Bisher eingetragen: ${n} ${n === 1 ? "Buch" : "Bücher"}`)],
      cta: { label: "Noch eins eintragen", onclick: () => { giftPending = true; setTimeout(() => $("lib-add").click(), 50); } },
      secondary: { label: "Das war's", onclick: () => askGiftPost(giftBooks) },
      onClose: () => askGiftPost(giftBooks),
    },
  ]);
}

// Frage, ob die Geschenke auf die Pinnwand sollen (ein automatischer Beitrag wie bei "Abgeschlossen")
function askGiftPost(books) {
  if (!books.length) return;
  const n = books.length;
  showStory([
    {
      tone: "primary",
      nodes: [coverRow(books), el("div", { className: "story-title" }, "Auf der", el("br", {}), "Pinnwand teilen?"), storyP("story-line", `${friendNick || "Deine Freundin"} sieht dann, was du dieses Jahr zu Weihnachten bekommen hast.`)],
      cta: {
        label: "Posten",
        onclick: async (btn) => {
          btn.disabled = true;
          try {
            const fields = { body: n === 1 ? `${me.display_name} hat dieses Buch zu Weihnachten bekommen.` : `${me.display_name} hat ${n} Bücher zu Weihnachten bekommen.`, book_id: books[0].id, auto: true, auto_kind: "gift" };
            if (n > 1) fields.auto_books = books.map((b) => b.id);
            await createPost(fields);
          } catch (err) {
            alert("Das Posten hat nicht geklappt: " + err.message + (n > 1 ? " (Migration 054 schon ausgeführt?)" : ""));
            btn.disabled = false;
            return false;
          }
          giftBooks = [];
          lsSet("coread-gift-done", "1");
          if (typeof loadFeed === "function") loadFeed();
        },
      },
      secondary: { label: "Nein danke", onclick: () => { giftBooks = []; lsSet("coread-gift-done", "1"); } },
    },
  ]);
}
// Wird das Buch-Fenster oder die Buchsuche geschlossen, ohne dass gespeichert wurde, gilt der Weihnachtsscreen nicht mehr
$("detail").addEventListener("close", () => { giftPending = false; });
$("add-dialog").addEventListener("close", () => setTimeout(() => { if (!$("detail").open) giftPending = false; }, 150));

function startParty(target) {
  const slide = el(
    "div",
    { className: "party-slide" },
    el("div", { className: "party-emoji" }, "🎉"),
    el("p", { className: "party-small" }, "Meilenstein erreicht!"),
    el("div", { className: "party-big" }, String(target)),
    el("p", { className: "party-line" }, `${target === 1 ? "Buch" : "Bücher"} erfolgreich gelesen!`)
  );
  showParty([slide], "Weiter", 5500);
}

// Halbzeit des Leseziels: zwei Slides (Ermutigung, gelesene Seiten)
function startHalfway(done, target) {
  const n = done.length;
  const first = el(
    "div",
    { className: "party-slide" },
    el("div", { className: "party-emoji bounce" }, "💪"),
    el("p", { className: "party-small" }, "Halbzeit!"),
    el("div", { className: "party-big" }, `${n} von ${target}`),
    el("p", { className: "party-line" }, "Büchern geschafft! Weiter so!")
  );
  const slides = [first];
  const pages = done.reduce((sum, b) => sum + (Number(b.pages) || 0), 0);
  if (pages > 0) {
    slides.push(
      el(
        "div",
        { className: "party-slide" },
        el("p", { className: "party-small" }, "Bisher gelesen"),
        el("div", { className: "party-big" }, pages.toLocaleString("de-DE")),
        el("p", { className: "party-line" }, `Seiten in ${n} ${n === 1 ? "Buch" : "Büchern"}`)
      )
    );
  }
  showParty(slides, "Weiter so!", 3500);
}

function rainConfetti(canvas, duration) {
  const width = window.innerWidth, height = window.innerHeight, ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d");
  const colors = ["#e4bc7f", "#b1d6c2", "#345457", "#8b789f", "#c9c9de", "#e58f8f"];
  const pieces = Array.from({ length: 180 }, (_, i) => ({
    x: Math.random() * width,
    y: -20 - Math.random() * height, // gestaffelt, damit es eine Weile regnet
    w: 6 + Math.random() * 6,
    speed: 0.14 + Math.random() * 0.18, // Pixel pro Millisekunde
    phase: Math.random() * Math.PI * 2,
    color: colors[i % colors.length],
  }));
  const start = performance.now();
  (function frame(now) {
    const t = Math.max(0, now - start);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = Math.max(0, Math.min(1, (duration - t) / 900)); // am Ende ausblenden
    for (const p of pieces) {
      ctx.save();
      ctx.translate(p.x + Math.sin(t / 400 + p.phase) * 18, p.y + p.speed * t);
      ctx.rotate(t / 300 + p.phase);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.w / 4, p.w, (p.w / 2) * (0.4 + Math.abs(Math.cos(t / 200 + p.phase))));
      ctx.restore();
    }
    if (t < duration && canvas.isConnected) requestAnimationFrame(frame);
  })(start);
}

// ---------- Statistik: gelesene Seiten pro Monat ----------
let statsYear = new Date().getFullYear();
const MONTH_SHORT = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const MONTH_LONG = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

// Gelesene Bücher zählen mit allen Seiten in ihrem Abschlussmonat; Bücher unter "Ich lese gerade" mit dem aktuellen Seitenstand im laufenden Monat
// Seitenzahl: aus dem Katalog, sonst die selbst eingetragene, sonst die nachgeschlagene (siehe ensurePages)
const PAGES_CACHE_KEY = "coread-pages-v1";
const pagesCache = (() => { try { return JSON.parse(localStorage.getItem(PAGES_CACHE_KEY)) || {}; } catch (e) { return {}; } })();
const pagesOf = (b) => b.pages || (b.entry && b.entry.pagesTotal) || (pagesCache[b.id] && pagesCache[b.id].n) || 0;
const pagesTried = new Set(); // pro Sitzung jedes Buch nur einmal versuchen

// Manche Bücher (z. B. aus dem CSV-Import) haben keine Seitenzahl. Die Statistik schlägt sie dann über die ISBN nach:
// Nationalbibliothek (lobid), Open Library, zuletzt Google Books. Das Ergebnis wird auf dem Gerät gemerkt.
const normTxt = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
async function lookupPages(book) {
  const isbn = String(book.isbn || "").replace(/[-\s]/g, "");
  const sources = [];
  if (isbn) {
    sources.push(
      async () => (await lookupLobid(isbn)).map((r) => r.pages).find(Boolean),
      async () => (await lookupOlEdition(isbn)).map((r) => r.pages).find(Boolean),
      async () => (await searchGoogle(isbn, "")).map((r) => r.pages).find(Boolean)
    );
  }
  // Rückfall ohne Treffer über die ISBN: Suche nach Titel und Autor, nur bei eindeutig passendem Titel und Autor
  const title = normTxt(book.title);
  const author = normTxt((book.authors || [])[0] || "");
  const surname = author.split(" ").filter(Boolean).pop() || "";
  if (title) {
    const fits = (r) => {
      const t = normTxt(r.title);
      const okTitle = t && (t === title || t.startsWith(title + " ") || title.startsWith(t + " "));
      const okAuthor = !surname || (r.authors || []).some((a) => normTxt(a).includes(surname));
      return okTitle && okAuthor;
    };
    const q = `${book.title} ${(book.authors || [])[0] || ""}`.trim();
    sources.push(
      async () => (await searchGoogle(q, "")).filter(fits).map((r) => r.pages).find(Boolean),
      async () => (await searchOpenLibrary(q, "")).filter(fits).map((r) => r.pages).find(Boolean)
    );
  }
  for (const src of sources) {
    try { const n = await src(); if (n > 0 && n < 5000) return n; } catch (e) {}
  }
  return 0;
}

async function ensurePages(lib) {
  const week = 7 * 24 * 3600 * 1000;
  const todo = lib.filter((b) => b.entry && (b.entry.status === "read" || b.entry.status === "reading") && !pagesOf(b) && (b.isbn || b.title) && !pagesTried.has(b.id)
    && !(pagesCache[b.id] && pagesCache[b.id].miss && Date.now() - pagesCache[b.id].miss < week)).slice(0, 40);
  if (!todo.length) return false;
  todo.forEach((b) => pagesTried.add(b.id));
  let changed = false;
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const b = todo[next++];
      const n = await lookupPages(b);
      pagesCache[b.id] = n ? { n } : { miss: Date.now() };
      if (n) changed = true;
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  try { localStorage.setItem(PAGES_CACHE_KEY, JSON.stringify(pagesCache)); } catch (e) {}
  return changed;
}
const STATS_AUDIO_KEY = "coread-stats-audio";
const statsAudio = () => { try { return localStorage.getItem(STATS_AUDIO_KEY) !== "0"; } catch (e) { return true; } };
function pagesPerMonth(year, lib = myLibrary) {
  const months = new Array(12).fill(0);
  const withAudio = statsAudio();
  lib = lib.filter((b) => withAudio || !(b.entry && b.entry.audiobook));
  for (const b of lib) {
    const e = b.entry;
    if (e.status === "read" && e.finishedAt && e.finishedAt.startsWith(String(year)) && pagesOf(b)) {
      months[Number(e.finishedAt.slice(5, 7)) - 1] += pagesOf(b);
    }
  }
  const now = new Date();
  if (year === now.getFullYear()) {
    for (const b of lib) {
      if (b.entry.status === "reading") months[now.getMonth()] += Math.max(0, currentPage(b) || 0);
    }
  }
  return months;
}

// Zeichnet die Seiten-Statistik in eine Kachel. Eigene Statistik: Startseite; die der anderen: Reiter der Freundin.
// yr merkt sich je Kachel das gezeigte Jahr.
const friendStats = { year: new Date().getFullYear(), lib: [] };
function renderPagesChart(box = $("home-stats"), lib = myLibrary, yr = null) {
  if (!box) return;
  const redraw = () => renderPagesChart(box, lib, yr);
  ensurePages(lib).then((changed) => { if (changed) redraw(); });
  const getYear = () => (yr ? yr.year : statsYear);
  const setYear = (v) => { if (yr) yr.year = v; else statsYear = v; };
  const now = new Date();
  const months = pagesPerMonth(getYear(), lib);
  const total = months.reduce((a, b) => a + b, 0);
  const fmt = (n) => n.toLocaleString("de-DE");
  const isCurrentYear = getYear() === now.getFullYear();
  const monthsDone = isCurrentYear ? now.getMonth() + 1 : 12;
  const avg = Math.round(total / monthsDone);
  const peak = Math.max(...months, 0);
  const step = peak <= 400 ? 100 : peak <= 1000 ? 250 : peak <= 2000 ? 500 : 1000;
  const top = Math.max(step, Math.ceil(peak / step) * step);

  const prev = el("button", { className: "stats-nav", type: "button" }, "‹");
  const next = el("button", { className: "stats-nav", type: "button" }, "›");
  prev.setAttribute("aria-label", "Vorheriges Jahr");
  next.setAttribute("aria-label", "Nächstes Jahr");
  prev.onclick = () => { setYear(getYear() - 1); redraw(); };
  next.onclick = () => { setYear(getYear() + 1); redraw(); };
  next.disabled = getYear() >= now.getFullYear();
  // Zurück nur bis zum ersten Jahr mit gelesenen Büchern
  const years = lib.filter((b) => b.entry && b.entry.status === "read" && b.entry.finishedAt).map((b) => Number(b.entry.finishedAt.slice(0, 4))).filter((y) => y > 1900);
  const minYear = Math.min(now.getFullYear(), ...years);
  prev.disabled = getYear() <= minYear;
  const head = el("div", { className: "stats-head" }, el("strong", {}, "Gelesene Seiten"), el("span", { className: "stats-year" }, prev, String(getYear()), next));
  const missingBooks = lib.filter((b) => b.entry && b.entry.status === "read" && b.entry.finishedAt && b.entry.finishedAt.startsWith(String(getYear())) && !pagesOf(b) && needsPages(b));
  const caption = el("p", { className: "meta stats-sub", role: "status" }, `${fmt(total)} Seiten ${isCurrentYear ? "in diesem Jahr" : "im Jahr " + getYear()} · Ø ${fmt(avg)} pro Monat`);
  // Bücher ohne Seitenzahl: Hinweis antippen zeigt, welche es sind (Tippen auf ein Buch öffnet es)
  const missingBox = el("div", { className: "stats-missing" });
  if (missingBooks.length) {
    const note = el("button", { className: "stats-missing-btn", type: "button" }, `${missingBooks.length} ${missingBooks.length === 1 ? "Buch" : "Bücher"} ohne Seitenzahl nicht mitgezählt ▾`);
    const list = el("div", { className: "stats-missing-list", hidden: true },
      ...missingBooks.map((b) => {
        const row = el("button", { className: "stats-missing-row", type: "button" }, `${b.title}${(b.authors || [])[0] ? " – " + b.authors[0] : ""}`);
        row.onclick = () => showDetail(b, lib !== myLibrary);
        return row;
      }));
    note.onclick = () => { list.hidden = !list.hidden; note.textContent = note.textContent.replace(/[▾▴]$/, list.hidden ? "▾" : "▴"); };
    missingBox.append(note, list);
  }

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const line = el("div", { className: "stats-grid" }, el("span", {}, fmt(Math.round(top * f))));
    line.style.bottom = f * 100 + "%";
    return line;
  });
  const bars = el("div", { className: "stats-bars" });
  months.forEach((v, i) => {
    const bar = el("button", { className: "stats-bar" + (isCurrentYear && i === now.getMonth() ? " cur" : ""), type: "button" });
    bar.style.height = (v ? Math.max(1, (v / top) * 100) : 0) + "%";
    bar.setAttribute("aria-label", `${MONTH_LONG[i]}: ${fmt(v)} Seiten`);
    bar.onclick = () => { caption.textContent = `${MONTH_LONG[i]} ${getYear()}: ${fmt(v)} Seiten`; };
    bars.append(bar);
  });
  const plot = el("div", { className: "stats-plot" }, ...grid, bars);
  const labels = el("div", { className: "stats-months" }, ...MONTH_SHORT.map((m) => el("span", {}, m)));
  // Chips: Seitenzahl (Monate) oder Bücher (pro Jahr)
  let tab = "pages";
  try { tab = localStorage.getItem("coread-stats-tab") === "books" ? "books" : "pages"; } catch (e) {}
  const chipBtn = (key, label) => {
    const b = el("button", { className: "btn" + (tab === key ? "" : " secondary"), type: "button" }, label);
    b.onclick = () => { try { localStorage.setItem("coread-stats-tab", key); } catch (e) {} redraw(); };
    return b;
  };
  const chips = el("div", { className: "actions subtabs stats-chips" }, chipBtn("books", "Bücher"), chipBtn("pages", "Seitenzahl"));
  if (tab === "books") box.replaceChildren(chips, booksPerYearChart(lib));
  else box.replaceChildren(chips, head, caption, plot, labels, missingBox);
}

// Gelesene Bücher pro Jahr (ab 2021)
function booksPerYearChart(lib) {
  const last = Math.max(new Date().getFullYear(), 2021);
  const countIn = (y) => lib.filter((b) => b.entry && b.entry.status === "read" && b.entry.finishedAt && b.entry.finishedAt.startsWith(String(y))).length;
  // Start im ersten Jahr mit gelesenen Büchern (frühestens 2021), leere Anfangsjahre entfallen
  let first = 2021;
  while (first < last && !countIn(first)) first++;
  const years = [];
  for (let y = first; y <= last; y++) years.push(y);
  const counts = years.map(countIn);
  const top = Math.max(1, ...counts);
  const bars = el("div", { className: "stats-bars yearbars" },
    ...counts.map((n, i) => {
      const col = el("div", { className: "ybar-col" }, el("span", { className: "ybar-n" }, String(n)));
      const bar = el("div", { className: "stats-bar" + (years[i] === last ? " cur" : "") });
      bar.style.height = n ? `max(2px, calc((100% - 20px) * ${n / top}))` : "0";
      col.append(bar);
      return col;
    })
  );
  const labels = el("div", { className: "stats-months" }, ...years.map((y) => el("span", {}, String(y))));
  return el("div", { className: "stats-years" }, el("div", { className: "stats-head" }, el("strong", {}, "Gelesene Bücher pro Jahr")), el("div", { className: "stats-plot year-plot" }, bars), labels);
}

function renderYearTile() {
  checkGoalParty();
  const goal = activeGoal();
  if (goal) {
    $("year-label").textContent = goalLabel(goal);
    $("year-count").textContent = `${booksReadBetween(goal.period_start, goal.period_end).length}/${goal.target}`;
    return;
  }
  const year = String(new Date().getFullYear());
  $("year-label").textContent = `Gelesen ${year}`;
  $("year-count").textContent = booksReadIn(year).length;
}

function openGoalDialog(pick) {
  const goal = pick || activeGoal();
  const year = new Date().getFullYear();
  $("goal-title").textContent = goal ? "Meilenstein bearbeiten" : "Meilenstein hinzufügen";
  const from = makeDateField(goal ? goal.period_start : `${year}-01-01`);
  const to = makeDateField(goal ? goal.period_end : `${year}-12-31`);
  const target = el("input", { type: "number", min: "1", max: "1000", step: "1", placeholder: "z. B. 15", inputMode: "numeric" });
  if (goal) target.value = goal.target;
  const msg = el("p", { role: "status", className: "meta" });
  const progress = el("p", { className: "meta" });
  const updateProgress = () => {
    const s = from.value();
    const e = to.value();
    if (s && e && e >= s && target.value) {
      progress.textContent = `Stand: ${booksReadBetween(s, e).length}/${Math.round(Number(target.value))} Büchern`;
    } else {
      progress.textContent = "";
    }
  };
  target.oninput = updateProgress;
  updateProgress();

  const save = el("button", { className: "btn", type: "button" }, "Speichern");
  save.onclick = async () => {
    if (from.bad() || to.bad() || !from.value() || !to.value()) {
      msg.textContent = "Bitte gib Beginn und Ende als TT.MM.JJJJ ein.";
      return;
    }
    if (to.value() < from.value()) {
      msg.textContent = "Das Ende liegt vor dem Beginn.";
      return;
    }
    const n = Math.round(Number(target.value));
    if (!n || n < 1 || n > 1000) {
      msg.textContent = "Bitte gib eine Anzahl Bücher zwischen 1 und 1000 ein.";
      return;
    }
    save.disabled = true;
    const fields = { period_start: from.value(), period_end: to.value(), target: n };
    const { error } = goal
      ? await sb.from("reading_goals").update(fields).eq("id", goal.id)
      : await sb.from("reading_goals").insert(fields);
    if (error) {
      msg.textContent = "Speichern hat nicht geklappt: " + error.message;
      save.disabled = false;
      return;
    }
    await loadGoals();
    $("goal-dialog").close();
    renderHome();
  };
  const actions = el("div", { className: "actions" }, save);
  if (goal) {
    const del = el("button", { className: "btn secondary", type: "button" }, "Löschen");
    del.onclick = async () => {
      if (!(await askConfirm("Diesen Meilenstein wirklich löschen?"))) return;
      const { error } = await sb.from("reading_goals").delete().eq("id", goal.id);
      if (error) {
        msg.textContent = "Löschen hat nicht geklappt: " + error.message;
        return;
      }
      await loadGoals();
      $("goal-dialog").close();
      renderHome();
    };
    actions.append(del);
  }
  // Gibt es mehrere Meilensteine (z. B. 2026 und 2027), lässt sich hier zwischen ihnen wechseln
  const liveGoals = goals.filter((g) => g.period_end >= todayLocal()); // abgelaufene Ziele (z. B. 2026 ab 1.1.2027) sind weg, egal ob erreicht
  const picker = liveGoals.length > 1
    ? el("div", { className: "goal-pick" }, ...[...liveGoals].sort((a, b) => a.period_start.localeCompare(b.period_start)).map((g) => {
        const b = el("button", { className: "btn secondary goal-pick-b", type: "button" }, goalLabel(g).replace("Gelesen ", "Ziel "));
        b.setAttribute("aria-pressed", goal && g.id === goal.id ? "true" : "false");
        b.onclick = () => openGoalDialog(g);
        return b;
      }))
    : null;
  $("goal-content").replaceChildren(
    ...(picker ? [picker] : []),
    el("div", { className: "field" }, "Zeitraum von", from.root),
    el("div", { className: "field" }, "Zeitraum bis", to.root),
    el("label", { className: "field" }, "Anzahl der Bücher", target),
    progress,
    actions,
    msg
  );
  $("goal-dialog").showModal();
}
$("goal-close").onclick = () => $("goal-dialog").close();

// ---------- Rabatt-Hinweis (Daten aus deals.json, wird wöchentlich aktualisiert) ----------
let dealsData = null;
const TAG_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="8.5" r="1.2"/></svg>';
async function loadDeals() {
  try {
    const r = await fetch("deals.json?t=" + Date.now(), { cache: "no-store" });
    dealsData = r.ok ? await r.json() : { deals: [] };
  } catch (e) {
    dealsData = { deals: [] };
  }
  renderDeals();
}
function activeDeals() {
  const today = new Date().toISOString().slice(0, 10);
  return ((dealsData && dealsData.deals) || []).filter((d) => d.shop && d.percent && (!d.from || d.from <= today) && (!d.until || d.until >= today));
}
function dealScope(d) {
  return String(d.scope || "Medien").replace(/\s*\(.*\)\s*$/, "") || "Medien";
}
function dealDate(iso) {
  const [, m, d] = iso.split("-");
  return `${Number(d)}.${Number(m)}.`;
}
function renderDeals() {
  const box = $("deal-banner");
  if (!box) return;
  const deals = activeDeals();
  const sig = deals.map((d) => `${d.shop}${d.percent}${d.until || ""}`).join("|");
  let closed = "";
  try { closed = localStorage.getItem("bookclub-deals-closed") || ""; } catch (e) {}
  if (!deals.length || closed === sig) {
    box.hidden = true;
    return;
  }
  const icon = el("span", { className: "deal-icon" });
  icon.innerHTML = TAG_SVG;
  const close = el("button", { className: "deal-close", type: "button", "aria-label": "Hinweis schließen" }, "×");
  close.onclick = (ev) => {
    ev.stopPropagation();
    try { localStorage.setItem("bookclub-deals-closed", sig); } catch (e) {}
    box.hidden = true;
  };
  let body;
  if (deals.length === 1) {
    const d = deals[0];
    const until = d.until ? `Läuft bis ${dealDate(d.until)}` : "Aktion läuft";
    body = el("div", { className: "deal-body" }, el("strong", {}, `${d.shop}: ${d.percent} % auf ${dealScope(d)}`), el("span", { className: "meta" }, `${until}${d.code ? " · Code antippen zum Kopieren" : ""}`));
    box.onclick = async () => {
      if (d.code) {
        try { await navigator.clipboard.writeText(d.code); } catch (e) {}
        box.querySelector(".meta").textContent = `Code ${d.code} kopiert`;
      }
      if (d.url) window.open(d.url, "_blank", "noopener");
    };
  } else {
    body = el("div", { className: "deal-body" }, el("strong", {}, "Bücher gerade günstiger"), ...deals.map((d) => el("span", { className: "deal-line" }, el("b", {}, d.shop), ` · ${d.percent} % auf ${dealScope(d)}${d.until ? `, bis ${dealDate(d.until)}` : ""}`)));
    box.onclick = null;
  }
  box.replaceChildren(icon, body, close);
  box.hidden = false;
}

// ---------- Startseite anordnen ----------
const HOME_BLOCKS = [
  ["hero", "home-hero", "Ich lese gerade"],
  ["tracker", "home-tracker", "Lese-Tracker"],
  ["countdown", "home-countdown", "Countdown"],
  ["tiles", "home-tiles", "Zahlen-Kacheln"],
  ["duo", "home-duo", "Statistik"],
  ["want", "home-genres", "Merkliste"],
  ["series", "home-series", "Reihen"],
  ["recs", "home-recs", "Empfehlungen"],
];
const HOME_LAYOUT_KEY = "coread-home-layout";
function homeLayout() {
  let l = me && me.home_layout;
  if (!l) { try { l = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)); } catch (e) {} }
  const ids = HOME_BLOCKS.map((b) => b[0]);
  const order = (l && Array.isArray(l.order) ? l.order : []).filter((k) => ids.includes(k));
  ids.forEach((k, i) => { if (!order.includes(k)) { const prev = ids.slice(0, i).reverse().find((p) => order.includes(p)); order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, k); } });
  const hidden = (l && Array.isArray(l.hidden) ? l.hidden : []).filter((k) => ids.includes(k));
  return { order, hidden };
}
function applyHomeLayout() {
  const view = $("view-home");
  if (!view) return;
  const { order, hidden } = homeLayout();
  let anchor = $("deal-banner"); // Hinweis-Banner bleibt immer oben
  for (const key of order) {
    const node = $(HOME_BLOCKS.find((b) => b[0] === key)[1]);
    if (!node) continue;
    if (anchor) anchor.after(node); else view.prepend(node);
    anchor = node;
    node.classList.toggle("home-off", hidden.includes(key));
  }
}
async function saveHomeLayout(layout) {
  if (!layout.buddy) {
    const prev = (me && me.home_layout && me.home_layout.buddy) || null;
    if (prev) layout = { ...layout, buddy: prev };
  }
  try { localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout)); } catch (e) {}
  if (me) {
    me.home_layout = layout;
    const { error } = await sb.from("profiles").update({ home_layout: layout }).eq("id", me.id);
    if (error) delete me.home_layout; // Migration 049 fehlt noch: gilt nur auf diesem Gerät
  }
}
function openArrangeDialog(cfg) {
  const dlg = el("dialog", { className: "sheet series-pick home-arrange-dlg" });
  const { order, hidden } = cfg.layout();
  const list = el("div", { className: "home-arrange-list" });
  const rowOf = (key) => {
    const label = cfg.blocks.find((b) => b[0] === key)[2];
    const grip = el("button", { className: "series-grip", type: "button", title: "Gedrückt halten und ziehen" }, "⋮⋮");
    grip.setAttribute("aria-label", `${label} verschieben`);
    const sw = el("input", { type: "checkbox", className: "slider", checked: !hidden.includes(key) });
    sw.setAttribute("aria-label", `${label} anzeigen`);
    const row = el("div", { className: "home-arrange-row" }, el("span", {}, label), sw, grip);
    row.dataset.key = key;
    grip.onpointerdown = (ev) => {
      ev.preventDefault();
      const startY = ev.clientY;
      let y = startY, base = 0;
      row.classList.add("dragging");
      const move = (e) => {
        y = e.clientY;
        row.style.transform = `translateY(${y - startY - base}px)`;
        const sibs = [...list.children].filter((r) => r !== row);
        const target = sibs.find((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
        const cur = row.nextElementSibling;
        if ((target || null) !== cur && (target || null) !== row) {
          row.style.transform = "";
          const before = row.getBoundingClientRect().top;
          list.insertBefore(row, target || null);
          base += row.getBoundingClientRect().top - before;
          row.style.transform = `translateY(${y - startY - base}px)`;
        }
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        row.classList.remove("dragging");
        row.style.transform = "";
        commit();
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    };
    sw.onchange = commit;
    return row;
  };
  function commit() {
    const rows = [...list.children];
    cfg.save({ order: rows.map((r) => r.dataset.key), hidden: rows.filter((r) => !r.querySelector("input").checked).map((r) => r.dataset.key) });
    cfg.apply();
  }
  list.append(...order.map(rowOf));
  const done = el("button", { className: "btn", type: "button" }, "Fertig");
  done.onclick = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener("cancel", () => dlg.remove());
  dlg.append(el("h3", {}, cfg.title), el("p", { className: "meta" }, "Ziehe die Blöcke am Griff in die gewünschte Reihenfolge. Mit dem Regler blendest du einen Block aus."), list, done);
  document.body.append(dlg);
  dlg.showModal();
}
$("home-arrange").onclick = () => openArrangeDialog({ title: "Startseite anordnen", blocks: HOME_BLOCKS, layout: homeLayout, save: saveHomeLayout, apply: applyHomeLayout });

// Buddy-Seite anordnen (gleiche Speicherung im Profil, unter dem Schlüssel "buddy")
const BUDDY_BLOCKS = [
  ["current", null, "Aktueller Buddy Read"],
  ["next", null, "Next Read"],
  ["done", null, "Gemeinsam gelesen"],
  ["tracker", null, "Tracker"],
];
function buddyLayout() {
  let l = me && me.home_layout && me.home_layout.buddy;
  if (!l) { try { l = (JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)) || {}).buddy; } catch (e) {} }
  const ids = BUDDY_BLOCKS.map((b) => b[0]);
  const order = [...new Set([...(l && Array.isArray(l.order) ? l.order : []).filter((k) => ids.includes(k)), ...ids])];
  const hidden = (l && Array.isArray(l.hidden) ? l.hidden : []).filter((k) => ids.includes(k));
  return { order, hidden };
}
function saveBuddyLayout(layout) {
  let cur = (me && me.home_layout) || null;
  if (!cur) { try { cur = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)); } catch (e) {} }
  return saveHomeLayout({ ...(cur || {}), buddy: layout });
}
// Die Blöcke der Buddy-Seite werden nach dem Aufbau in Container gepackt und in gespeicherter Reihenfolge angeordnet
let buddyCuts = null;
function applyBuddyLayout() {
  const box = $("buddy");
  if (!box) return;
  const kids = [...box.children].filter((n) => !n.classList.contains("buddy-block"));
  const blocks = new Map([...box.querySelectorAll(":scope > .buddy-block")].map((n) => [n.dataset.key, n]));
  if (!blocks.size && !(kids.length && buddyCuts)) return; // Seite noch nicht aufgebaut
  if (kids.length && buddyCuts) {
    const cuts = [0, ...buddyCuts, kids.length];
    BUDDY_BLOCKS.forEach(([key], i) => {
      const w = el("div", { className: "buddy-block" });
      w.dataset.key = key;
      w.append(...kids.slice(cuts[i], cuts[i + 1]));
      blocks.set(key, w);
    });
    buddyCuts = null;
  }
  const { order, hidden } = buddyLayout();
  const fl = box.querySelector(".bflow");
  const sl = fl ? fl.scrollLeft : 0;
  box.replaceChildren(...order.map((k) => blocks.get(k)).filter(Boolean));
  if (fl && sl) fl.scrollLeft = sl;
  for (const [k, n] of blocks) n.classList.toggle("home-off", hidden.includes(k));
}
$("buddy-arrange").onclick = () => openArrangeDialog({ title: "Buddy-Seite anordnen", blocks: BUDDY_BLOCKS, layout: buddyLayout, save: saveBuddyLayout, apply: applyBuddyLayout });

// ---- Lese-Tracker: kleine Kacheln pro Wochentag und Monatsraster (Tabelle reading_days, Migration 057) ----
const TRACKER_OPEN_KEY = "coread-tracker-open";
let readingDays = new Map(); // "2026-12-28" -> Seiten
let readingDaysLoaded = false;
let readingDaysTried = 0;
let trackerEditDay = null;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
async function loadReadingDays() {
  if (!me) return;
  const from = new Date(new Date().getFullYear() - 1, 0, 1);
  try {
    const { data, error } = await sb.from("reading_days").select("day, pages").eq("user_id", me.id).gte("day", ymd(from));
    if (error) throw error;
    readingDays = new Map((data || []).map((r) => [r.day, r.pages]));
    readingDaysLoaded = true;
  } catch (err) { readingDaysLoaded = false; }
}
async function setReadingDay(day, pages, keep = true) {
  if (keep) readingDays.set(day, pages); else readingDays.delete(day);
  try {
    if (keep) await sb.from("reading_days").upsert({ user_id: me.id, day, pages, updated_at: new Date().toISOString() }, { onConflict: "user_id,day" });
    else await sb.from("reading_days").delete().eq("user_id", me.id).eq("day", day);
  } catch (err) {}
}
// Beim Fortschritts-Update: heutigen Tag als gelesen markieren, Seiten dazuzählen
function logReadingPages(pages, mark) {
  if (!mark || !me) return;
  const day = ymd(new Date());
  setReadingDay(day, (readingDays.get(day) || 0) + pages, true).then(() => renderTracker());
}
function readingStreak(days = readingDays) {
  let n = 0;
  const d = new Date();
  if (!days.has(ymd(d))) d.setDate(d.getDate() - 1); // heute noch offen zählt die Serie nicht ab
  while (days.has(ymd(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
// Countdown bis zum Erscheinen eines Buchs: ein Countdown pro Konto, die Freundin sieht ihn mit
let countdownRows = [];
let countdownFetched = 0;
const coverRetried = new Set();
const formatDe = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };
const parseDe = (str) => {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec((str || "").trim());
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return d.getFullYear() === Number(m[3]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[1]) ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const daysUntil = (dateStr) => Math.round((Date.parse(dateStr + "T00:00:00") - Date.parse(ymd(new Date()) + "T00:00:00")) / 86400000);
async function renderCountdown(force) {
  const box = $("home-countdown");
  if (!box || !me) return;
  if (force || Date.now() - countdownFetched > 60000) {
    try {
      const ids = [me.id].concat(friend ? [friend.id] : []);
      const { data, error } = await sb.from("release_countdown").select("user_id, title, author, release_date, cover").in("user_id", ids);
      if (error) throw error;
      countdownRows = data || [];
      countdownFetched = Date.now();
    } catch (err) { countdownFetched = Date.now(); box.hidden = true; return; }
  }
  const mine = countdownRows.find((r) => r.user_id === me.id);
  let theirs = countdownRows.find((r) => friend && r.user_id === friend.id);
  // Zählen beide auf dasselbe Buch, nur einen Countdown zeigen
  const norm = (t) => String(t || "").trim().toLowerCase();
  const same = !!(mine && theirs && norm(mine.title) === norm(theirs.title) && norm(mine.author) === norm(theirs.author) && mine.release_date === theirs.release_date);
  if (same) theirs = null;
  box.hidden = !mine && !theirs; // ohne aktiven Countdown gar nicht anzeigen
  if (box.hidden) return;
  const rows = [mine, theirs].filter(Boolean).map((r) => {
    const own = r.user_id === me.id;
    const n = daysUntil(r.release_date);
    const cover = r.cover ? el("img", { className: "cd-cover", src: r.cover, alt: "", onerror() { this.replaceWith(el("div", { className: "cd-cover cd-nocover" })); } }) : el("div", { className: "cd-cover cd-nocover" });
    const right = el("div", { className: "cd-right" });
    if (n > 0) right.append(el("b", {}, String(n)), el("span", {}, n === 1 ? "Tag" : "Tage"));
    else right.append(el("span", { className: "cd-today" }, n === 0 ? "Erscheint heute" : "Erschienen"));
    right.append(el("em", {}, formatDe(r.release_date)));
    const info = el("div", { className: "cd-info" }, el("p", { className: "cd-book" }, r.title), el("p", { className: "cd-author" }, [r.author, own ? (same ? "mit " + (friendNick || friend.display_name) : "") : (friendNick || friend.display_name) ].filter(Boolean).join(" · ")));
    const row = el("div", { className: "cd-row" + (own ? " own" : "") }, cover, info, right);
    if (own) {
      row.onclick = () => openCountdownDialog(r);
    } else {
      const copy = el("button", { className: "btn secondary small cd-want", type: "button" }, "Für mich übernehmen");
      copy.onclick = async () => {
        if (mine && !(await askConfirm("Dein aktueller Countdown wird dadurch ersetzt. Fortfahren?"))) return;
        copy.disabled = true;
        const { error } = await sb.from("release_countdown").upsert({ user_id: me.id, title: r.title, author: r.author, release_date: r.release_date, cover: r.cover, updated_at: new Date().toISOString() });
        if (error) { copy.disabled = false; copy.textContent = "Hat nicht geklappt"; return; }
        renderCountdown(true);
      };
      info.append(copy);
      if (n <= 0) {
        const toWant = el("button", { className: "btn small cd-want", type: "button" }, "Auf die Merkliste");
        toWant.onclick = async (ev) => {
          ev.stopPropagation();
          toWant.disabled = true;
          try {
            const found = (await searchBooks(`${r.title} ${r.author || ""}`.trim(), "de"))[0];
            if (!found) throw new Error("nicht gefunden");
            await saveEntry(found, { status: "want", owned: false, audiobook: false, startedAt: null, finishedAt: null, progress: null, rating: null, customCover: null });
            await sb.from("release_countdown").delete().eq("user_id", me.id);
            await reloadMyLibrary();
            renderHome();
            renderCountdown(true);
          } catch (err) { toWant.disabled = false; toWant.textContent = "Nicht gefunden, nochmal"; }
        };
        info.append(toWant);
      }
    }
    return row;
  });
  box.replaceChildren(...rows);
  // Fehlendes Cover einmal pro Sitzung automatisch nachsuchen (Buch kann inzwischen in der Datenbank sein)
  if (mine && !mine.cover && !coverRetried.has(mine.title)) {
    coverRetried.add(mine.title);
    searchBooks(`${mine.title} ${mine.author || ""}`.trim(), "de").then(async (hits) => {
      const hit = hits.find((b) => b.cover);
      if (!hit) return;
      const { error } = await sb.from("release_countdown").update({ cover: hit.cover }).eq("user_id", me.id);
      if (!error) renderCountdown(true);
    }).catch(() => {});
  }
}
// Noch nicht erschienene Bücher einer Autor:in mit bekanntem Erscheinungsdatum (Google Books, neueste zuerst)
async function searchUpcoming(author) {
  const params = new URLSearchParams({ q: `inauthor:"${author.trim()}"`, orderBy: "newest", maxResults: "40", printType: "books" });
  if (typeof GOOGLE_BOOKS_KEY !== "undefined" && GOOGLE_BOOKS_KEY) params.set("key", GOOGLE_BOOKS_KEY);
  const res = await fetch(`${GOOGLE_BOOKS_URL}?${params}`);
  if (!res.ok) throw new Error(`Google Books Fehler ${res.status}`);
  const data = await res.json();
  const today = ymd(new Date());
  const seen = new Set();
  return (data.items || []).map(toBook)
    .filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b.publishedDate) && b.publishedDate > today)
    .filter((b) => { const k = b.title.toLowerCase() + b.publishedDate; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((x, y) => (x.publishedDate < y.publishedDate ? -1 : 1));
}
// Autor:innen-Vorschläge aus der eigenen Bibliothek, wenn man tippt
function attachAuthorSuggest(input) {
  const box = el("div", { className: "author-suggest" });
  const names = [...new Set(myLibrary.flatMap((b) => b.authors || []).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const update = () => {
    const q = input.value.trim().toLowerCase();
    box.replaceChildren();
    if (q.length < 2) return;
    for (const n of names.filter((x) => x.toLowerCase().includes(q) && x.toLowerCase() !== q).slice(0, 5)) {
      const b = el("button", { type: "button", className: "author-sug" }, n);
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => { input.value = n; box.replaceChildren(); input.dispatchEvent(new Event("input")); };
      box.append(b);
    }
  };
  input.addEventListener("input", update);
  return box;
}

function openCountdownDialog(existing) {
  const dlg = el("dialog", { className: "sheet series-pick top-sheet" });
  const close = () => { dlg.close(); dlg.remove(); };
  const msg = el("p", { className: "meta cd-msg", role: "status" });
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Schließen");
  cancel.onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  let authorText = existing ? existing.author || "" : "";
  let pickedCover = null;

  // Schritt 2: Titel und Datum (vorbefüllt nach Treffer oder leer bei manueller Eingabe)
  const showForm = (prefill = {}) => {
    const author = el("input", { type: "text", placeholder: "Autor:in", value: authorText, autocomplete: "off" });
    const title = el("input", { type: "text", placeholder: "Titel", value: prefill.title !== undefined ? prefill.title : existing ? existing.title : "", autocomplete: "off" });
    const date = el("input", { type: "text", inputmode: "numeric", maxLength: 10, placeholder: "Erscheinungstermin (TT.MM.JJJJ)", autocomplete: "off", className: "cd-date", value: formatDe(prefill.date !== undefined ? prefill.date : existing ? existing.release_date : "") });
    date.addEventListener("input", () => {
      const d = date.value.replace(/\D/g, "").slice(0, 8);
      date.value = d.length > 4 ? `${d.slice(0, 2)}.${d.slice(2, 4)}.${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}.${d.slice(2)}` : d;
    });
const dateField = date;
    const coverNow = () => pickedCover || (existing && existing.cover) || null;
    const thumb = el("div", { className: "cd-up-thumb" });
    const drawThumb = () => { const c = coverNow(); thumb.replaceChildren(...(c ? [el("img", { src: c, alt: "" })] : [])); };
    drawThumb();
    const fileInput = el("input", { type: "file", accept: "image/*", hidden: true });
    const upBtn = el("button", { className: "btn secondary small", type: "button" }, "Cover hochladen");
    upBtn.onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      upBtn.disabled = true; upBtn.textContent = "Lade hoch …";
      try { pickedCover = await uploadCover({ id: "countdown" }, f); drawThumb(); }
      catch (err) { msg.textContent = "Upload hat nicht geklappt: " + (err && err.message ? err.message : "Fehler"); }
      upBtn.disabled = false; upBtn.textContent = "Cover hochladen";
    };
    const coverRow = el("div", { className: "cd-up-row" }, thumb, upBtn, fileInput);
    const authorSug = attachAuthorSuggest(author);
    msg.className = "meta cd-msg";
    msg.textContent = prefill.note || "Das Cover wird über Titel und Autor:in automatisch gesucht.";
    const save = el("button", { className: "btn", type: "button" }, "Countdown aktivieren");
    save.onclick = async () => {
      const iso = parseDe(date.value);
      if (!title.value.trim() || !iso) { msg.textContent = "Bitte Titel und Datum im Format TT.MM.JJJJ eintragen."; return; }
      save.disabled = true;
      msg.textContent = "Suche Cover …";
      try {
        let cover = pickedCover || (existing && existing.cover) || null;
        if (!cover) {
          try { const hit = (await searchBooks(`${title.value.trim()} ${author.value.trim()}`, "de")).find((b) => b.cover); cover = hit ? hit.cover : null; } catch (err) {}
        }
        const { error } = await sb.from("release_countdown").upsert({ user_id: me.id, title: title.value.trim(), author: author.value.trim() || null, release_date: iso, cover, updated_at: new Date().toISOString() });
        if (error) throw error;
        close();
        renderCountdown(true);
      } catch (err) { save.disabled = false; msg.textContent = "Konnte nicht gespeichert werden: " + (err && err.message ? err.message : "unbekannter Fehler"); }
    };
    const nodes = [el("h3", {}, existing ? "Countdown bearbeiten" : "Neuer Countdown"), msg, author, authorSug, title, dateField, coverRow, save];
    if (existing) {
      const del = el("button", { className: "link-btn drop-link", type: "button" }, "Countdown löschen");
      del.onclick = async () => {
        if (!(await askConfirm("Diesen Countdown löschen?"))) return;
        await sb.from("release_countdown").delete().eq("user_id", me.id);
        close();
        renderCountdown(true);
      };
      nodes.push(el("div", { className: "drop-row" }, del));
    }
    nodes.push(cancel);
    dlg.replaceChildren(...nodes);
    if (!existing && !title.value) title.focus();
  };

  // Schritt 1: Autor:in eingeben und nach kommenden Büchern suchen
  const showSearch = () => {
    const author = el("input", { type: "text", placeholder: "Autor:in, z. B. Sarah J. Maas", value: authorText, autocomplete: "off" });
    const found = el("div", { className: "edition-list" });
    const authorSug = attachAuthorSuggest(author);
    msg.textContent = "";
    const searchBtn = el("button", { className: "btn", type: "button" }, "Neue Bücher suchen");
    const run = async () => {
      authorText = author.value.trim();
      if (!authorText) { msg.textContent = "Bitte zuerst die Autor:in eintragen."; return; }
      searchBtn.disabled = true;
      msg.textContent = "Suche kommende Bücher …";
      found.replaceChildren();
      let hits = [];
      try { hits = await searchUpcoming(authorText); } catch (err) { hits = []; }
      searchBtn.disabled = false;
      if (!hits.length) { showForm({ title: "", date: "", note: "Kein kommendes Buch gefunden. Trag Titel und Erscheinungsdatum selbst ein." }); return; }
      msg.textContent = "Tippe auf das Buch, das du zählen möchtest.";
      for (const b of hits.slice(0, 12)) {
        const row = el("button", { className: "edition-row", type: "button" },
          b.cover ? el("img", { src: b.cover, alt: "", width: 36, height: 54 }) : el("span"),
          el("span", {}, el("strong", {}, b.title), el("span", { className: "meta" }, ` ${formatDe(b.publishedDate)}`)));
        row.onclick = () => { if (b.authors[0]) authorText = b.authors[0]; pickedCover = b.cover || null; showForm({ title: b.title, date: b.publishedDate, note: "Übernommen. Prüfe das Datum." }); };
        found.append(row);
      }
      const manual = el("button", { className: "link-btn drop-link", type: "button" }, "Nichts dabei? Selbst eintragen");
      manual.onclick = () => showForm({ title: "", date: "" });
      found.append(el("div", { className: "drop-row" }, manual));
    };
    searchBtn.onclick = run;
    author.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } };
    dlg.replaceChildren(el("h3", {}, "Neuer Countdown"), msg, author, authorSug, searchBtn, found, cancel);
  };

  if (existing) showForm(); else showSearch();
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- Gemeinsame Zitate-Sammlung ----------
const QUOTE_DEFAULT_TAGS = ["Fantasy", "Liebe", "Freundschaft"];
let quotesRows = [];
let quotesLoaded = false;
let quotesQuery = "";
let quotesTag = "";
const stripQuoteMarks = (t) => String(t || "").trim().replace(/^[„"“»«‚‘]+\s*/, "").replace(/\s*[“”"«»’]+$/, "");
const quoteText = (t) => `„${stripQuoteMarks(t)}“`;
const allQuoteTags = () => {
  const used = new Set();
  quotesRows.forEach((q) => (q.tags || []).forEach((t) => used.add(t)));
  const extra = [...used].filter((t) => !QUOTE_DEFAULT_TAGS.includes(t)).sort((a, b) => a.localeCompare(b, "de"));
  return [...QUOTE_DEFAULT_TAGS, ...extra];
};
async function loadQuotes(force) {
  if (quotesLoaded && !force) return;
  const { data, error } = await sb.from("quotes").select("id, user_id, book_id, title, author, page, body, tags, created_at").order("created_at", { ascending: false });
  if (error) { $("quotes-status").textContent = "Zitate sind noch nicht eingerichtet (Migration 061 fehlt)."; return; }
  quotesRows = data || [];
  quotesLoaded = true;
}
async function renderQuotes(force) {
  $("quotes-status").textContent = quotesLoaded ? "" : "Lade Zitate …";
  await loadQuotes(force);
  if ($("view-quotes").hidden) return;
  const q = normalize(quotesQuery).trim();
  const shown = quotesRows.filter((r) => (!quotesTag || (r.tags || []).includes(quotesTag)) && (!q || normalize([r.body, r.title, r.author, ...(r.tags || [])].join(" ")).includes(q)));
  // Tag-Reihe: "Alle" plus alle vorhandenen Tags
  const chip = (label, on, fn) => { const b = el("button", { className: "q-tag-chip" + (on ? " on" : ""), type: "button" }, label); b.onclick = fn; return b; };
  $("quotes-tags").replaceChildren(
    chip("Alle", !quotesTag, () => { quotesTag = ""; renderQuotes(); }),
    ...allQuoteTags().map((t) => chip(t, quotesTag === t, () => { quotesTag = quotesTag === t ? "" : t; renderQuotes(); }))
  );
  if (quotesLoaded) $("quotes-status").textContent = shown.length ? "" : quotesRows.length ? "Keine Treffer." : "Noch keine Zitate. Tippe auf +, um das erste einzutragen.";
  $("quotes-grid").replaceChildren(...shown.map((r) => {
    const tile = el("button", { className: "q-tile", type: "button" });
    const tags = el("div", { className: "q-tile-tags" }, ...(r.tags || []).map((t) => el("span", {}, t)));
    const src = [r.title, r.author, r.page ? `S. ${r.page}` : ""].filter(Boolean).join(" · ");
    tile.append(tags, el("div", { className: "q-tile-main" }, el("p", { className: "q-tile-text" }, quoteText(r.body))), el("p", { className: "q-tile-src" }, src));
    tile.onclick = () => openQuoteDialog(r);
    return tile;
  }));
}
function openQuoteDialog(existing, prefill = {}) {
  const own = !existing || existing.user_id === me.id;
  const dlg = el("dialog", { className: "sheet series-pick top-sheet quote-dlg" });
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener("cancel", () => dlg.remove());
  const msg = el("p", { className: "meta", role: "status" });
  const src = existing || prefill;
  const body = el("textarea", { rows: 5, maxLength: 2000, placeholder: "Zitat", value: stripQuoteMarks(src.body || "") });
  const title = el("input", { type: "text", placeholder: "Buch", autocomplete: "off", value: src.title || "" });
  const author = el("input", { type: "text", placeholder: "Autor:in", autocomplete: "off", value: src.author || "" });
  const page = el("input", { type: "number", min: "1", inputMode: "numeric", placeholder: "Seite", value: src.page || "" });
  let bookId = src.book_id || null;
  const sug = el("div", { className: "author-suggest" });
  title.addEventListener("input", () => {
    bookId = null;
    const t = normalize(title.value).trim();
    sug.replaceChildren();
    if (t.length < 2) return;
    for (const b of myLibrary.filter((x) => normalize(x.title).includes(t)).slice(0, 5)) {
      const btn = el("button", { type: "button", className: "author-sug" }, `${b.title}${b.authors && b.authors[0] ? " · " + b.authors[0] : ""}`);
      btn.onmousedown = (e) => e.preventDefault();
      btn.onclick = () => { title.value = b.title; author.value = (b.authors || [])[0] || ""; bookId = b.id; sug.replaceChildren(); };
      sug.append(btn);
    }
  });
  const chosen = new Set(src.tags || []);
  const tagBox = el("div", { className: "q-tags q-dlg-tags" });
  const drawTags = () => {
    const names = [...new Set([...allQuoteTags(), ...chosen])];
    tagBox.replaceChildren(...names.map((t) => {
      const b = el("button", { className: "q-tag-chip" + (chosen.has(t) ? " on" : ""), type: "button" }, t);
      b.setAttribute("aria-pressed", String(chosen.has(t)));
      if (own) b.onclick = () => { chosen.has(t) ? chosen.delete(t) : chosen.add(t); drawTags(); };
      return b;
    }));
  };
  drawTags();
  const newTag = el("input", { type: "text", placeholder: "Neuer Tag", maxLength: 24, autocomplete: "off" });
  const addTag = el("button", { className: "btn secondary small", type: "button" }, "Hinzufügen");
  const doAddTag = () => { const t = newTag.value.trim().replace(/\s+/g, " "); if (!t) return; chosen.add(t.charAt(0).toUpperCase() + t.slice(1)); newTag.value = ""; drawTags(); };
  addTag.onclick = doAddTag;
  newTag.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); doAddTag(); } };
  const save = el("button", { className: "btn", type: "button" }, existing ? "Speichern" : "Zur Sammlung hinzufügen");
  save.onclick = async () => {
    const text = stripQuoteMarks(body.value);
    if (!text || !title.value.trim()) { msg.textContent = "Bitte Zitat und Buch eintragen."; return; }
    save.disabled = true;
    const row = { body: text, title: title.value.trim(), author: author.value.trim() || null, page: page.value !== "" ? Math.max(1, Math.round(Number(page.value))) : null, book_id: bookId, tags: [...chosen] };
    const res = existing
      ? await sb.from("quotes").update({ ...row, updated_at: new Date().toISOString() }).eq("id", existing.id)
      : await sb.from("quotes").insert({ ...row, user_id: me.id });
    if (res.error) { save.disabled = false; msg.textContent = "Speichern hat nicht geklappt: " + res.error.message + (/quotes/.test(res.error.message) ? " (Migration 061 in Supabase ausführen)" : ""); return; }
    close();
    await loadQuotes(true);
    if (!$("view-quotes").hidden) renderQuotes();
  };
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Schließen");
  cancel.onclick = close;
  const nodes = [el("h3", {}, existing ? "Zitat" : "Neues Zitat")];
  if (own) {
    nodes.push(body, title, sug, el("div", { className: "q-dlg-row" }, author, page), tagBox, el("div", { className: "q-dlg-row" }, newTag, addTag), msg, save);
    if (existing) {
      const del = el("button", { className: "link-btn drop-link", type: "button" }, "Zitat löschen");
      del.onclick = async () => {
        if (!(await askConfirm("Dieses Zitat löschen?"))) return;
        const { error } = await sb.from("quotes").delete().eq("id", existing.id);
        if (error) { msg.textContent = "Löschen hat nicht geklappt: " + error.message; return; }
        close();
        await loadQuotes(true);
        if (!$("view-quotes").hidden) renderQuotes();
      };
      nodes.push(el("div", { className: "drop-row" }, del));
    }
  } else {
    nodes.push(el("p", { className: "q-read-text" }, quoteText(existing.body)), el("p", { className: "meta q-read-src" }, [existing.title, existing.author, existing.page ? `S. ${existing.page}` : ""].filter(Boolean).join(" · ")), tagBox);
  }
  nodes.push(cancel);
  dlg.replaceChildren(...nodes);
  document.body.append(dlg);
  dlg.showModal();
}
$("home-quotes-btn").onclick = () => showTab("quotes");
$("quotes-back").onclick = () => showTab("home");
$("quotes-add").onclick = () => openQuoteDialog(null);
$("quotes-search").oninput = () => { quotesQuery = $("quotes-search").value; renderQuotes(); };
// 1 oder 2 Zitate pro Reihe (pro Gerät gemerkt)
(() => {
  const apply = (n, save) => {
    $("quotes-grid").classList.toggle("cols1", n === 1);
    $("quotes-cols1").setAttribute("aria-pressed", String(n === 1));
    $("quotes-cols2").setAttribute("aria-pressed", String(n !== 1));
    if (save) { try { localStorage.setItem("quotesCols", String(n)); } catch (err) {} }
  };
  try { apply(localStorage.getItem("quotesCols") === "1" ? 1 : 2, false); } catch (err) {}
  $("quotes-cols1").onclick = () => apply(1, true);
  $("quotes-cols2").onclick = () => apply(2, true);
})();

$("home-countdown-btn").onclick = () => openCountdownDialog(me ? countdownRows.find((r) => r.user_id === me.id) || null : null);
async function renderTracker() {
  const box = $("home-tracker");
  if (!box || !me) return;
  const hasReading = myLibrary.some((b) => b.entry.status === "reading") || readingDays.size > 0;
  box.hidden = !hasReading;
  if (!hasReading) return;
  if (!readingDaysLoaded) {
    if (Date.now() - readingDaysTried < 60000) { box.hidden = true; return; }
    readingDaysTried = Date.now();
    await loadReadingDays();
    if (!readingDaysLoaded) { box.hidden = true; return; }
  }
  drawTracker(box, readingDays, finishedDaysOf(myLibrary));
}

function longestStreak(days, from, to) {
  let best = 0, cur = 0;
  for (const d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) {
    if (days.has(ymd(d))) { cur++; if (cur > best) best = cur; } else cur = 0;
  }
  return best;
}
const TR_NAMES = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
function trDayTile(days, d, todayKey, cls) {
  const key = ymd(d);
  const has = days.has(key);
  const t = el("span", { className: "ttile " + cls + (has ? " on" : "") + (key === todayKey ? " today" : "") + (key > todayKey ? " future" : ""), role: "img",
    "aria-label": `${d.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" })}: ${has ? "gelesen" : "nicht gelesen"}` }, String(d.getDate()));
  return t;
}
function openTrackerSheet(days, finished = new Set()) {
  const now = new Date();
  const todayKey = ymd(now);
  let mode = "month", year = now.getFullYear(), month = now.getMonth();
  const dlg = el("dialog", { className: "sheet series-pick tracker-dlg" });
  const body = el("div", { className: "tr-body" });
  const close = () => { dlg.close(); dlg.remove(); };
  const draw = () => {
    const seg = el("div", { className: "detail-tabs tr-seg" },
      el("button", { className: "dtab" + (mode === "month" ? " on" : ""), type: "button", onclick: () => { mode = "month"; draw(); } }, "Monat"),
      el("button", { className: "dtab" + (mode === "year" ? " on" : ""), type: "button", onclick: () => { mode = "year"; draw(); } }, "Jahr"));
    const x = el("button", { className: "tr-x", type: "button", "aria-label": "Schließen", onclick: close }, "✕");
    const top = el("div", { className: "tr-top" }, el("span"), seg, x);
    const nav = (label, prev, next) => el("div", { className: "tr-nav" },
      el("button", { type: "button", "aria-label": "Zurück", onclick: prev }, "‹"), el("span", {}, label), el("button", { type: "button", "aria-label": "Weiter", onclick: next }, "›"));
    const stat = (n, l) => el("div", {}, el("b", {}, String(n)), el("span", {}, l));
    let head, stats, grid;
    if (mode === "month") {
      const first = new Date(year, month, 1);
      const last = new Date(year, month + 1, 0);
      let read = 0;
      for (let d = 1; d <= last.getDate(); d++) if (days.has(ymd(new Date(year, month, d)))) read++;
      head = nav(first.toLocaleDateString("de-DE", { month: "long", year: "numeric" }),
        () => { month--; if (month < 0) { month = 11; year--; } draw(); },
        () => { month++; if (month > 11) { month = 0; year++; } draw(); });
      stats = el("div", { className: "tr-stats" }, stat(readingStreak(days), "Aktueller Streak"), stat(longestStreak(days, first, last), "Längster Streak"), stat(read, "Gelesene Tage"));
      grid = el("div", { className: "tr-month" }, ...TR_NAMES.map((n) => el("span", { className: "tr-wd" }, n)));
      for (let i = 0; i < (first.getDay() + 6) % 7; i++) grid.append(el("span"));
      for (let d = 1; d <= last.getDate(); d++) grid.append(trDayTile(days, new Date(year, month, d), todayKey, "big"));
    } else {
      const from = new Date(year, 0, 1), to = new Date(year, 11, 31);
      let read = 0, pages = 0;
      for (const d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) { const k = ymd(d); if (days.has(k)) { read++; pages += days.get(k) || 0; } }
      head = nav(String(year), () => { year--; draw(); }, () => { year++; draw(); });
      stats = el("div", { className: "tr-stats" }, stat(longestStreak(days, from, to), "Längster Streak"), stat(read, "Gelesene Tage"), stat(pages, "Seiten"));
      grid = el("div", { className: "tr-year" });
      for (let m = 0; m < 12; m++) {
        const f = new Date(year, m, 1), n = new Date(year, m + 1, 0).getDate();
        const g = el("div", { className: "tr-mini" });
        for (let i = 0; i < (f.getDay() + 6) % 7; i++) g.append(el("b"));
        for (let d = 1; d <= n; d++) { const dd = new Date(year, m, d); g.append(el("i", { className: (days.has(ymd(dd)) ? "on" : "") + (ymd(dd) === todayKey ? " today" : "") + (finished.has(ymd(dd)) ? " fin" : "") })); }
        grid.append(el("div", {}, el("div", { className: "tr-mname" }, f.toLocaleDateString("de-DE", { month: "short" })), g));
      }
    }
    body.replaceChildren(top, head, stats, grid);
  };
  dlg.append(body);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  draw();
  dlg.showModal();
}

function drawTracker(box, days, finished) {
  const now = new Date();
  const todayKey = ymd(now);
  const streak = readingStreak(days);
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const row = el("div", { className: "tr-week" });
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    row.append(el("div", { className: "tr-col" }, el("span", { className: "tr-wd" }, TR_NAMES[i]), trDayTile(days, d, todayKey, "big")));
  }
  const head = el("div", { className: "tracker-head" },
    el("span", { className: "tracker-title" }, "Lese-Tracker"),
    el("span", { className: "tracker-sub" }, streak ? `${streak} ${streak === 1 ? "Tag" : "Tage"} in Folge` : "Heute noch nichts gelesen"),
    el("span", { className: "tracker-chev" }, "›"));
  box.onclick = () => openTrackerSheet(days, finished);
  box.setAttribute("role", "button");
  box.tabIndex = 0;
  box.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openTrackerSheet(days, finished); } };
  box.replaceChildren(head, row);
}


let friendReadingDays = new Map();
// Tage, an denen ein Buch abgeschlossen wurde (für das Häkchen in der Jahresübersicht)
const finishedDaysOf = (lib) => new Set((lib || []).filter((b) => b.entry.status === "read" && b.entry.finishedAt).map((b) => String(b.entry.finishedAt).slice(0, 10)));
async function renderFriendTracker(lib) {
  const box = $("friend-tracker");
  if (!box || !friend) return;
  try {
    const from = new Date(new Date().getFullYear() - 1, 0, 1);
    const { data, error } = await sb.from("reading_days").select("day, pages").eq("user_id", friend.id).gte("day", ymd(from));
    if (error) throw error;
    friendReadingDays = new Map((data || []).map((r) => [r.day, r.pages]));
  } catch (err) { box.hidden = true; return; }
  box.hidden = friendReadingDays.size === 0;
  if (box.hidden) return;
  drawTracker(box, friendReadingDays, finishedDaysOf(lib));
}

function renderHome() {
  applyHomeLayout();
  if (dealsData) renderDeals();
  // Neueste zuerst: nach Beginn-Datum absteigend (ohne Datum = frisch hinzugefügt, ganz vorn); gleiche Werte behalten die Bibliotheks-Reihenfolge
  const reading = myLibrary
    .filter((b) => b.entry.status === "reading")
    .map((b, i) => ({ b, i, k: b.entry.startedAt || "9999-12-31" }))
    .sort((x, y) => (x.k < y.k ? 1 : x.k > y.k ? -1 : x.i - y.i))
    .map((x) => x.b);
  const hero = $("home-hero");

  if (!reading.length) {
    homeBookId = null;
    const searchBtn = el("button", { className: "btn secondary", type: "button" }, "Suchen");
    searchBtn.onclick = () => {
      showTab("library");
      setTimeout(() => $("lib-search").focus(), 50);
    };
    const scanBtn = el("button", { className: "btn", type: "button" }, "Scannen");
    scanBtn.onclick = () => {
      showTab("library");
      $("lib-add").click();
      $("add-sheet-scan").click();
    };
    hero.replaceChildren(
      el(
        "div",
        { className: "hero compact hero-none" },
        el("div", { className: "hero-cover" }, el("div", { className: "hero-none-ph" }, "+")),
        el(
          "div",
          { className: "hero-info" },
          el("div", { className: "hero-none-title" }, "Was liest du gerade?"),
          el("p", { className: "meta hero-none-sub" }, "Füge es hinzu und deine Statistik startet mit der ersten Seite."),
          el("div", { className: "hero-none-btns" }, searchBtn, scanBtn)
        )
      )
    );
  } else {
    let index = reading.findIndex((b) => b.id === homeBookId);
    if (index < 0) index = 0;
    homeBookId = reading[index].id;

    // Mehrere Bücher: seitlich wischen (Swipe), Punkte zeigen die Position
    const track = el(
      "div",
      { className: "carousel" },
      ...reading.map((b) => el("div", { className: "slide" }, heroCard(b)))
    );
    const dots = reading.map((b, i) => {
      const dot = el("button", {
        className: i === index ? "dot active" : "dot",
        type: "button",
        "aria-label": `Buch ${i + 1}: ${b.title}`,
      });
      dot.onclick = () => track.scrollTo({ left: i * track.clientWidth, behavior: "smooth" });
      return dot;
    });
    track.onscroll = () => {
      const i = Math.round(track.scrollLeft / track.clientWidth);
      if (reading[i]) {
        homeBookId = reading[i].id;
        dots.forEach((dot, j) => dot.classList.toggle("active", j === i));
      }
    };
    hero.replaceChildren(track, ...(reading.length > 1 ? [el("div", { className: "dots" }, ...dots)] : []));
    if (index > 0) requestAnimationFrame(() => (track.scrollLeft = index * track.clientWidth));
  }

  const owned = myLibrary.filter((b) => b.entry.owned).length;
  $("shelf-count").textContent = owned;

  renderYearTile();
  renderPagesChart();
  renderYearOverview(); // liegt im Bookjournal, bleibt nach Änderungen aktuell

  $("stack-count").textContent = stackBooks().length;
  renderHomeWant();
  renderTracker();
  renderCountdown();
  renderHomeSeries();
  renderGenreManage();
  renderSeriesManage();
  renderVolumeTool();
  renderFlagTool();
  renderRecs();
  refreshRecs();
}

// Stapel ungelesener Bücher (SuB): gekauft (Bücherregal) und noch zu lesen
function stackBooks() {
  return myLibrary.filter(isUnread);
}


// Bücher, die im angegebenen Jahr beendet wurden (neueste zuerst)
function booksReadIn(year, lib = myLibrary) {
  if (year === "none") return lib.filter((b) => b.entry.status === "read" && !b.entry.finishedAt);
  return lib
    .filter((b) => b.entry.status === "read" && b.entry.finishedAt && b.entry.finishedAt.startsWith(year))
    .sort((a, b) => b.entry.finishedAt.localeCompare(a.entry.finishedAt));
}

function formatDate(iso) {
  return new Date(iso + "T00:00:00").toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function readingPeriod(entry) {
  if (!entry.finishedAt) return "";
  if (!entry.startedAt) return `Beendet am ${formatDate(entry.finishedAt)}`;
  const days = Math.round(
    (new Date(entry.finishedAt) - new Date(entry.startedAt)) / 86400000
  ) + 1;
  const dur = days > 0 ? ` (${days} ${days === 1 ? "Tag" : "Tage"})` : "";
  return `${formatDate(entry.startedAt)} – ${formatDate(entry.finishedAt)}${dur}`;
}

let overviewYear = String(new Date().getFullYear());

// Jahre für den Filter: die letzten vier plus alle Jahre mit Einträgen
function overviewYears(lib = myLibrary) {
  // Das laufende Jahr immer, frühere Jahre nur, wenn es Einträge gibt
  const years = new Set([String(new Date().getFullYear())]);
  for (const b of lib) {
    if (b.entry.status === "read" && b.entry.finishedAt) years.add(b.entry.finishedAt.slice(0, 4));
  }
  const list = [...years].sort().reverse();
  return list;
}

const yearLabel = (year) => (year === "none" ? "Ohne Datum" : year);

// Bookjournal: das eigene oder das der Freundin (aus deren Bibliothek, nur zum Ansehen)
let journalView = "mine";
try {
  if (localStorage.getItem("coread-journal-view") === "friend") journalView = "friend";
} catch (e) {}
let journalFriendLib = null; // wird beim Öffnen des Journals frisch geladen
let journalSeq = 0;

const journalFlipped = new Map(); // Kachel-Seite je Buch (0 Start, 1 Satz, 2 Meinung); // umgedrehte Kacheln bleiben beim Verlassen des Journals erhalten

async function renderYearOverview() {
  const box = $("year-overview");
  box.hidden = false; // Jahreslisten bleiben immer sichtbar
  const seq = ++journalSeq;

  // Umschalter: nur wenn eine Freundin verbunden ist
  const sw = $("journal-switch");
  sw.hidden = !friend;
  if (!friend) journalView = "mine";
  $("journal-mine").className = journalView === "mine" ? "btn" : "btn secondary";
  $("journal-friend").className = journalView === "friend" ? "btn" : "btn secondary";
  $("journal-friend").textContent = `${friendNick}s Journal`;
  $("journal-title").textContent = journalView === "friend" ? `Bookjournal von ${friendNick}` : "Bookjournal";

  let lib = myLibrary;
  const readOnly = journalView === "friend";
  if (readOnly) {
    if (!journalFriendLib) {
      box.replaceChildren(el("p", { className: "meta" }, "Lade …"));
      try {
        journalFriendLib = await fetchLibrary(friend.id);
      } catch (err) {
        box.replaceChildren(el("p", { className: "meta" }, "Konnte das Journal nicht laden."));
        return;
      }
      if (seq !== journalSeq) return; // inzwischen wurde neu gezeichnet
    }
    lib = journalFriendLib;
  }

  const yearList = overviewYears(lib);
  if (!yearList.includes(overviewYear)) overviewYear = yearList[0];
  const filter = el(
    "div",
    { className: "actions subtabs" },
    ...yearList.map((year) => {
      const chip = el(
        "button",
        { className: year === overviewYear ? "btn" : "btn secondary", type: "button" },
        `${yearLabel(year)} (${booksReadIn(year, lib).length})`
      );
      chip.onclick = () => {
        overviewYear = year;
        renderYearOverview();
      };
      return chip;
    })
  );

  const books = booksReadIn(overviewYear, lib);
  if (!books.length) {
    box.replaceChildren(
      filter,
      el("p", { className: "meta" }, `Kein Buch in ${yearLabel(overviewYear)} beendet.`)
    );
    return;
  }
  const rows = books.map((book) => {
    const row = el("button", { className: "row", type: "button" });
    const cover = el("div", { className: "row-cover" }, coverElement(book));
    const info = el(
      "div",
      { className: "row-info" },
      el("div", { className: "title" }, book.title),
      el("div", { className: "author" }, book.authors.join(", ")),
      el("div", { className: "meta" }, readingPeriod(book.entry)),
      book.entry.rating ? el("div", { className: "meta" }, starNode(Number(book.entry.rating))) : ""
    );
    row.append(cover, info, audioBadge(book));
    // Steckbrief öffnet nur über das Cover
    cover.style.cursor = "pointer";
    cover.onclick = (ev) => { ev.stopPropagation(); showDetail(book, readOnly); };
    const sentence = book.entry && book.entry.shortNote;
    if (!sentence && !(book.entry && book.entry.opinion)) return row;
    // Tipp auf die Kachel: dreht zur "Geschichte in einem Satz", nächster Tipp dreht zurück
    const opinion = book.entry && book.entry.opinion;
    const spoil = !!(book.entry && book.entry.opinionSpoiler);
    const head = (hint) => el("div", { className: "row-backhead" }, el("div", { className: "title" }, book.title), hint ? el("span", { className: "row-next" }, hint) : "");
    const back = el("div", { className: "row-info row-back" }, head(opinion ? `${readOnly ? friendNick : friendNick === "Lindi" ? "Zaza" : "Lindi"}s Meinung${spoil ? " ⚠" : ""} ›` : ""), el("p", { className: "row-sentence" }, sentence || ""));
    const back2 = opinion ? el("div", { className: "row-info row-back" }, head(spoil ? "⚠ Achtung Spoiler" : ""), el("p", { className: "row-sentence" }, `„${opinion}“`)) : null;
    const fkey = (readOnly ? "f:" : "m:") + book.id;
    const faces = () => [[cover, info, audioBadge(book)], ...(sentence ? [[cover, back]] : []), ...(back2 ? [[cover, back2]] : [])];
    row.replaceChildren(...faces()[journalFlipped.get(fkey) || 0]);
    row.onclick = () => {
      row.classList.add("flipping");
      setTimeout(() => {
        const f = faces();
        const next = ((journalFlipped.get(fkey) || 0) + 1) % f.length;
        journalFlipped.set(fkey, next);
        row.replaceChildren(...f[next]);
        row.classList.remove("flipping");
      }, 160);
    };
    return row;
  });
  box.replaceChildren(
    filter,
    ...rows
  );
}

function setJournalView(view) {
  journalView = view;
  journalFriendLib = null; // beim Wechsel frisch laden
  try {
    localStorage.setItem("coread-journal-view", view);
  } catch (e) {}
  renderYearOverview();
}
$("journal-mine").onclick = () => setJournalView("mine");
$("journal-friend").onclick = () => setJournalView("friend");

$("tile-shelf").onclick = () => {
  libView = "mine";
  libList = "shelf";
  showTab("library");
};
$("tile-year").onclick = () => openGoalDialog();
$("tile-stack").onclick = () => {
  libView = "mine";
  libList = "unread";
  showTab("library");
};

// ---------- Pinnwand ----------

const FEED_PAGE = 20;
const MAX_PHOTOS = 4;
let feedLimit = FEED_PAGE;
let pendingPhotos = []; // ausgewählte Fotos für den neuen Eintrag

function formatDateTime(iso) {
  return new Date(iso).toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

let feedFriendLib = new Map(); // Buch-ID -> Buch aus der Bibliothek der anderen (für Reihe und Detailfenster)
let feedGift = {}; // Beitrags-ID -> Bücher eines Geschenk-Beitrags mit mehreren Büchern
let feedFriendLibAt = 0;
async function loadFriendLibForFeed() {
  if (!friend || (feedFriendLib.size && Date.now() - feedFriendLibAt < 120000)) return;
  try {
    const m = new Map();
    for (const b of await fetchLibrary(friend.id, "all")) m.set(b.id, b);
    feedFriendLib = m;
    feedFriendLibAt = Date.now();
  } catch (err) {}
}
async function loadFeed() {
  if (!$("feed").children.length) $("feed-status").textContent = "Lade …";
  const friendLibPromise = loadFriendLibForFeed();
  const { data, error } = await sb
    .from("posts")
    .select("id, user_id, title, body, images, rating, auto, auto_kind, started_at, finished_at, created_at, books(id, title, authors, cover, isbn), profiles!user_id(display_name)")
    .order("created_at", { ascending: false })
    .range(0, feedLimit); // ein Eintrag mehr als angezeigt, um "mehr laden" zu erkennen
  if (error) {
    $("feed-status").textContent = "Die Pinnwand konnte nicht geladen werden: " + error.message;
    return;
  }
  const hasMore = data.length > feedLimit;
  const posts = data.slice(0, feedLimit);

  // Kommentare und Reaktionen gleichzeitig mit den Foto-Links anfragen (schneller, weniger Ruckeln)
  const commentsPromise = posts.length ? sb.from("post_comments").select("id, post_id, user_id, body, created_at, profiles(display_name)").in("post_id", posts.map((p) => p.id)).order("created_at", { ascending: true }) : Promise.resolve({ data: [] });
  const reactionsPromise = posts.length ? sb.from("post_reactions").select("post_id, user_id, emoji").in("post_id", posts.map((p) => p.id)) : Promise.resolve({ data: [] });
  // Fotos liegen in einem privaten Speicher: zeitlich begrenzte Links holen
  const urls = {};
  const paths = posts.flatMap((p) => p.images || []);
  if (paths.length) {
    const { data: signed } = await sb.storage.from("post-images").createSignedUrls(paths, 3600);
    for (const item of signed || []) if (item.signedUrl) urls[item.path] = item.signedUrl;
  }

  // Kommentare zu allen angezeigten Beiträgen in einer Abfrage holen
  const commentsByPost = {};
  if (posts.length) {
    const { data: cs } = await commentsPromise;
    for (const c of cs || []) (commentsByPost[c.post_id] = commentsByPost[c.post_id] || []).push(c);
  }

  // Emoji-Reaktionen ebenfalls in einer Abfrage (falls Migration 024 noch fehlt: Feed läuft trotzdem)
  const reactionsByPost = {};
  if (posts.length) {
    const { data: rs } = await reactionsPromise;
    for (const r of rs || []) (reactionsByPost[r.post_id] = reactionsByPost[r.post_id] || []).push(r);
  }

  // Geschenk-Beiträge mit mehreren Büchern (Migration 054; fehlt sie noch, zeigt der Beitrag nur das erste Buch)
  feedGift = {};
  const giftIds = posts.filter((p) => p.auto_kind === "gift").map((p) => p.id);
  if (giftIds.length) {
    const { data: gp, error: gpErr } = await sb.from("posts").select("id, auto_books").in("id", giftIds);
    const multi = gpErr ? [] : (gp || []).filter((p) => p.auto_books && p.auto_books.length > 1);
    if (multi.length) {
      const { data: gb } = await sb.from("books").select("id, title, authors, cover, isbn").in("id", [...new Set(multi.flatMap((p) => p.auto_books))]);
      const byId = new Map((gb || []).map((b) => [b.id, b]));
      for (const p of multi) feedGift[p.id] = p.auto_books.map((id) => byId.get(id)).filter(Boolean);
    }
  }
  await friendLibPromise;
  if (posts.length) markFeedSeen(posts[0].created_at);
  $("feed-status").textContent = posts.length ? "" : "Noch keine Einträge. Schreib den ersten!";
  $("feed").replaceChildren(...posts.map((p) => postCard(p, urls, commentsByPost[p.id] || [], reactionsByPost[p.id] || [])));
  $("feed-more").hidden = !hasMore;
  requestAnimationFrame(checkClamps);
}

// "Mehr anzeigen" nur bei Beiträgen, die länger als 8 Zeilen sind
function checkClamps() {
  for (const body of document.querySelectorAll("#feed .post-body.clamp")) {
    body.nextElementSibling.hidden = body.scrollHeight <= body.clientHeight + 1;
  }
}
window.addEventListener("resize", checkClamps);

// Lesezeitraum eines Beitrags: aus dem Beitrag, bei eigenen alten Beiträgen ersatzweise aus der Bibliothek
function postPeriod(post, mine) {
  const entry = (mine && (myLibrary.find((b) => b.id === post.books.id) || {}).entry) || {};
  return readingPeriod({
    startedAt: post.started_at || entry.startedAt || null,
    finishedAt: post.finished_at || entry.finishedAt || null,
  });
}

// Großes Cover links, Angaben rechts: Titel, Autor:in, Sterne, Zeitraum, Nachricht
function finishedBlock(post, stars, period, message) {
  const mineBook = post.user_id === me.id;
  const own = mineBook ? myLibrary.find((b) => b.id === post.books.id) : null;
  const libBook = own || (!mineBook ? feedFriendLib.get(post.books.id) : null) || null;
  const cover = own || { title: post.books.title, cover: post.books.cover, authors: post.books.authors || [], isbn: post.books.isbn || null, fallbackCover: post.books.isbn ? openLibraryCover(post.books.isbn) : null };
  const e = (libBook && libBook.entry) || {};
  const vol = libBook ? volumeOf(libBook) : null;
  const seriesLine = e.series ? e.series + (vol != null ? ` · ${volLabel(vol)}` : "") : "";
  const opensDetail = !mineBook && !!libBook && (!post.auto_kind || post.auto_kind === "gift");
  const coverBox = el("div", { className: "auto-cover" }, coverElement(cover));
  const infoBox = el(
    "div",
    { className: "auto-info" },
    post.auto ? el("span", { className: post.auto_kind === "gift" ? "auto-chip chip-gift" : "auto-chip chip-done" }, post.auto_kind === "gift" ? "Geschenk" : "Abgeschlossen") : "",
    el("h3", {}, post.books.title),
    seriesLine ? el("div", { className: "meta series-line" }, seriesLine) : "",
    el("div", { className: "author" }, (post.books.authors || []).join(", ")),
    stars || "",
    period ? el("div", { className: "meta" }, period) : "",
    el("p", { className: "auto-text" }, message)
  );
  const body = el("div", { className: "auto-body" }, coverBox, infoBox);
  if (opensDetail) {
    body.classList.add("tappable");
    body.setAttribute("role", "button");
    body.setAttribute("aria-label", `Details zu ${post.books.title}`);
    body.onclick = () => showDetail(libBook, true, null, false, false, post.auto_kind === "gift");
  }
  return body;
}

// Geschenk-Beitrag mit mehreren Büchern: Etikett, Cover in einer Reihe, Satz, Aufzählung "Titel, Autor:in"
function giftBlock(post, books, mine) {
  const covers = el("div", { className: "gift-covers" }, ...books.map((b) => {
    const own = mine ? myLibrary.find((x) => x.id === b.id) : null;
    const c = own || { title: b.title, cover: b.cover, authors: b.authors || [], isbn: b.isbn || null, fallbackCover: b.isbn ? openLibraryCover(b.isbn) : null };
    const node = el("div", { className: "gift-cover" }, coverElement(c));
    const fb = !mine ? feedFriendLib.get(b.id) : null;
    if (fb) {
      node.classList.add("tappable");
      node.setAttribute("role", "button");
      node.setAttribute("aria-label", `Details zu ${b.title}`);
      node.onclick = () => showDetail(fb, true, null, false, false, true);
    }
    return node;
  }));
  const list = el("ul", { className: "gift-list" }, ...books.map((b) => el("li", {}, [b.title, (b.authors || []).join(", ")].filter(Boolean).join(", "))));
  return el("div", { className: "gift-body" }, el("span", { className: "auto-chip chip-gift" }, "Geschenk"), covers, el("p", { className: "auto-text" }, post.body), list);
}

// Lange Texte: nur die ersten 8 Zeilen zeigen, Rest aufklappbar
function clampedBody(text) {
  const body = el("p", { className: "post-body clamp" }, text);
  const more = el("button", { className: "post-more", type: "button", hidden: true }, "Mehr anzeigen");
  more.onclick = () => {
    const open = body.classList.toggle("clamp") === false;
    more.textContent = open ? "Weniger anzeigen" : "Mehr anzeigen";
  };
  return [body, more];
}

// Emoji-Reaktionen: nur vergebene Emojis als kleine Chips, die Auswahl klappt hinter einem Smiley-Button auf
const REACTION_EMOJIS = ["❤️", "😍", "😂", "😢", "👏", "🔥"];
const SMILEY_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.9 12.5A9 9 0 1 1 11.5 3.1"/><path d="M9 10h.01M15 10h.01M9.5 14.5a3.5 3.5 0 0 0 5 0M18 3v4M16 5h4"/></svg>';
function reactionsBlock(post, initial) {
  let list = [...initial];
  let open = false;
  const row = el("div", { className: "pr" });
  const toggleReaction = async (emoji) => {
    const mineOn = list.some((r) => r.user_id === me.id && r.emoji === emoji);
    const before = list;
    list = mineOn ? list.filter((r) => !(r.user_id === me.id && r.emoji === emoji)) : [...list, { post_id: post.id, user_id: me.id, emoji }];
    open = false;
    paint();
    const { error } = mineOn
      ? await sb.from("post_reactions").delete().eq("post_id", post.id).eq("user_id", me.id).eq("emoji", emoji)
      : await sb.from("post_reactions").insert({ post_id: post.id, emoji });
    if (error) {
      list = before;
      paint();
      $("feed-status").textContent = "Reagieren hat nicht geklappt: " + error.message;
    }
  };
  const paint = () => {
    const chips = REACTION_EMOJIS.filter((emoji) => list.some((r) => r.emoji === emoji)).map((emoji) => {
      const all = list.filter((r) => r.emoji === emoji);
      const mineOn = all.some((r) => r.user_id === me.id);
      const chip = el("button", { className: "pr-chip" + (mineOn ? " on" : ""), type: "button" }, el("span", { className: "pr-emoji" }, emoji), el("span", { className: "pr-count" }, String(all.length)));
      chip.setAttribute("aria-pressed", mineOn ? "true" : "false");
      chip.setAttribute("aria-label", `${emoji} ${all.length}${mineOn ? ", von dir" : ""}`);
      chip.onclick = () => toggleReaction(emoji);
      return chip;
    });
    const add = el("button", { className: "pr-add", type: "button" });
    add.innerHTML = SMILEY_SVG;
    add.setAttribute("aria-label", "Mit Emoji reagieren");
    add.setAttribute("aria-expanded", open ? "true" : "false");
    add.onclick = (ev) => {
      ev.stopPropagation();
      open = !open;
      paint();
    };
    const wrap = el("span", { className: "pr-wrap" }, add);
    if (open) {
      const pick = el("div", { className: "pr-pick", role: "group" }, ...REACTION_EMOJIS.map((emoji) => {
        const b = el("button", { className: "pr-opt", type: "button" }, emoji);
        b.setAttribute("aria-label", `Mit ${emoji} reagieren`);
        b.onclick = (ev) => {
          ev.stopPropagation();
          toggleReaction(emoji);
        };
        return b;
      }));
      wrap.append(pick);
      // Außerhalb tippen schließt die Auswahl
      setTimeout(() => document.addEventListener("click", () => { if (open) { open = false; paint(); } }, { once: true }), 0);
    }
    row.replaceChildren(...chips, wrap);
  };
  paint();
  return row;
}

// Eigenen Kommentar nachträglich bearbeiten (Pinnwand und Buddy Read)
function editCommentInline(bodyEl, c, table, max, done) {
  const ta = el("textarea", { rows: 3, maxLength: max });
  ta.value = c.body;
  const ok = el("button", { className: "btn small", type: "button" }, "Speichern");
  const cancel = el("button", { className: "btn secondary small", type: "button" }, "Abbrechen");
  const err = el("div", { className: "meta pc-err" });
  const box = el("div", { className: "comment-edit" }, ta, el("div", { className: "comment-edit-row" }, ok, cancel), err);
  cancel.onclick = () => done();
  ok.onclick = async () => {
    const text = ta.value.trim();
    if (!text) return;
    ok.disabled = true;
    const { error } = await sb.from(table).update({ body: text }).eq("id", c.id);
    if (error) {
      ok.disabled = false;
      err.textContent = /policy|permission|row-level/i.test(error.message || "") ? "Bearbeiten ist noch nicht freigeschaltet (Migration 047 fehlt)." : "Speichern hat nicht geklappt: " + error.message;
      return;
    }
    c.body = text;
    done();
  };
  bodyEl.replaceWith(box);
  ta.focus();
}

// Kleine Icons (Stift, Mülleimer) rechts in der Kopfzeile eines eigenen Kommentars
const MINI_PEN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14 7l3 3"/></svg>';
const MINI_TRASH = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>';
function commentHead(text, own, onEdit, onDelete) {
  const head = el("div", { className: "comment-head" }, el("span", { className: "meta" }, text));
  if (own) {
    const edit = el("button", { className: "mini-icon", type: "button", title: "Bearbeiten" });
    edit.innerHTML = MINI_PEN;
    edit.setAttribute("aria-label", "Kommentar bearbeiten");
    edit.onclick = () => onEdit(edit);
    const del = el("button", { className: "mini-icon", type: "button", title: "Löschen" });
    del.innerHTML = MINI_TRASH;
    del.setAttribute("aria-label", "Kommentar löschen");
    del.onclick = onDelete;
    head.append(el("span", { className: "mini-icons" }, edit, del));
  }
  return head;
}

const openPostComments = new Set();
function postCommentsBlock(post, list, lead) {
  const wrap = el("div", { className: "pc" });
  const toggle = el("button", { className: "pc-toggle", type: "button" }, list.length ? `Kommentare (${list.length})` : "Kommentieren");
  const panel = el("div", { className: "pc-panel" });
  panel.hidden = !openPostComments.has(post.id);
  for (const c of list) {
    const own = c.user_id === me.id;
    const nm = own ? "Du" : (c.profiles && c.profiles.display_name) || friendNick || "Freundin";
    const pcBody = el("div", { className: "pc-body" }, c.body);
    const item = el("div", { className: "pc-item" }, commentHead(`${nm} · ${formatDateTime(c.created_at)}`, own,
      (editBtn) => { editBtn.disabled = true; editCommentInline(pcBody, c, "post_comments", 1000, () => loadFeed()); },
      async () => {
        if (!(await askConfirm("Kommentar löschen?"))) return;
        await sb.from("post_comments").delete().eq("id", c.id);
        loadFeed();
      }), pcBody);
    panel.append(item);
  }
  const input = el("input", { type: "text", maxLength: 1000, placeholder: "Kommentar schreiben …", autocomplete: "off" });
  const send = el("button", { className: "btn small", type: "button" }, "Senden");
  const err = el("div", { className: "meta pc-err" });
  const submit = async () => {
    const body = input.value.trim();
    if (!body) return;
    send.disabled = true;
    const { error } = await sb.from("post_comments").insert({ post_id: post.id, body });
    send.disabled = false;
    if (error) {
      err.textContent = "Senden hat nicht geklappt: " + error.message;
      return;
    }
    openPostComments.add(post.id);
    loadFeed();
  };
  send.onclick = submit;
  input.onkeydown = (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submit(); } };
  panel.append(el("div", { className: "pc-form" }, input, send), err);
  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    if (panel.hidden) openPostComments.delete(post.id);
    else openPostComments.add(post.id);
  };
  // Reaktionen (Chips + Smiley) und "Kommentieren" teilen sich eine Zeile
  wrap.append(el("div", { className: "pc-bar" }, ...(lead ? [lead] : []), toggle), panel);
  return wrap;
}

function postCard(post, urls, comments = [], reactions = []) {
  const mine = post.user_id === me.id;
  const name = mine ? "Du" : (post.profiles && post.profiles.display_name) || "Freundin";
  const authorName = mine ? me.display_name : (post.profiles && post.profiles.display_name) || "Freundin";
  const card = el(
    "article",
    { className: post.auto ? (post.auto_kind === "gift" ? "post auto gift" : "post auto") : "post" },
    el("div", { className: "post-head" }, el("strong", {}, name), el("span", { className: "post-head-right" }, el("span", { className: "meta" }, formatDateTime(post.created_at))))
  );
  const stars = post.rating
    ? el("div", { className: "post-stars", "aria-label": `${post.rating} von 5 Sternen` }, starNode(Number(post.rating), "★", true))
    : null;
  const hasImages = (post.images || []).length > 0;
  // Bewertung = geschriebener Beitrag zu einem Buch mit Sternen (kommt aus dem "Buch abgeschlossen"-Fenster)
  const isReview = !post.auto && !!post.books && !!post.rating;

  if (post.auto && post.books && feedGift[post.id] && feedGift[post.id].length > 1) {
    card.append(giftBlock(post, feedGift[post.id], mine));
  } else if (post.auto && post.books) {
    // Automatischer Beitrag: nur Cover + Angaben
    card.append(finishedBlock(post, stars, postPeriod(post, mine), post.body));
  } else if (isReview && !hasImages) {
    // Bewertung ohne Foto: wie der automatische Beitrag, darunter der Text
    card.append(finishedBlock(post, stars, postPeriod(post, mine), `${authorName} hat „${post.books.title}“ abgeschlossen.`));
    if (post.title) card.append(el("h3", { className: "review-title" }, post.title));
    card.append(...clampedBody(post.body));
  } else {
    if (post.title) card.append(el("h3", {}, post.title));
    if (stars && !post.auto) card.append(stars);
    card.append(...clampedBody(post.body));
    if (stars && post.auto) card.append(stars);

    const images = (post.images || []).map((path) => urls[path]).filter(Boolean);
    if (images.length) {
      card.append(
        el(
          "div",
          { className: "post-images n" + images.length },
          ...images.map((url) => el("img", { src: url, alt: "Foto", loading: "lazy" }))
        )
      );
    }
    if (post.books) {
      const book = { title: post.books.title, cover: post.books.cover, authors: post.books.authors || [], isbn: post.books.isbn || null, fallbackCover: post.books.isbn ? openLibraryCover(post.books.isbn) : null };
      const period = isReview ? postPeriod(post, mine) : "";
      card.append(
        el(
          "div",
          { className: "post-book" },
          el("div", { className: "row-cover" }, coverElement(book)),
          el(
            "div",
            {},
            el("div", { className: "title" }, post.books.title),
            el("div", { className: "author" }, (post.books.authors || []).join(", ")),
            period ? el("div", { className: "meta" }, period) : ""
          )
        )
      );
    }
  }
  if (mine) {
    // Kleine, dezente Symbole oben rechts: Stift (nur bei Beiträgen mit Text) und Papierkorb
    const icon = (label, path, onclick) => {
      const b = el("button", { className: "post-icon", type: "button", title: label, "aria-label": label });
      b.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
      b.onclick = onclick;
      return b;
    };
    const del = icon("Löschen", '<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>', async () => {
      if (!(await askConfirm("Diesen Eintrag wirklich löschen?"))) return;
      del.disabled = true;
      if ((post.images || []).length) await sb.storage.from("post-images").remove(post.images);
      const { error } = await sb.from("posts").delete().eq("id", post.id);
      if (error) {
        del.disabled = false;
        $("feed-status").textContent = "Löschen hat nicht geklappt: " + error.message;
        return;
      }
      loadFeed();
    });
    const edit = icon("Bearbeiten", '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/>', () => openEditPost(post));
    // Automatisierte Beiträge nur löschen; ihre Sterne folgen der Bewertung in der Bibliothek
    card.querySelector(".post-head-right").append(...(post.auto ? [del] : [edit, del]));
  }
  // Automatische Beiträge ("... hat ... abgeschlossen") bleiben ohne Reaktionen und Kommentare
  if (!post.auto) card.append(postCommentsBlock(post, comments, reactionsBlock(post, reactions)));
  return card;
}

function renderPhotoList(list, box, addBtn) {
  box.replaceChildren(
    ...list.map((file, i) => {
      const remove = el("button", { className: "preview-remove", type: "button", "aria-label": "Foto entfernen" }, "×");
      remove.onclick = () => {
        list.splice(i, 1);
        renderPhotoList(list, box, addBtn);
      };
      return el("div", { className: "preview" }, el("img", { src: URL.createObjectURL(file), alt: "Vorschau" }), remove);
    })
  );
  addBtn.hidden = list.length >= MAX_PHOTOS;
}

function renderPreviews() {
  renderPhotoList(pendingPhotos, $("post-previews"), $("post-photo-btn"));
}

// Lädt Fotos in den privaten Speicher und gibt die Pfade zurück
async function uploadPostPhotos(files) {
  const uploaded = [];
  try {
    for (const file of files) {
      const blob = await resizeToJpeg(file, 1000);
      const path = `${me.id}/${crypto.randomUUID()}.jpg`;
      const { error } = await sb.storage.from("post-images").upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
      if (error) throw error;
      uploaded.push(path);
    }
  } catch (err) {
    if (uploaded.length) await sb.storage.from("post-images").remove(uploaded);
    throw err;
  }
  return uploaded;
}

async function createPost(fields) {
  const { error } = await sb.from("posts").insert(fields);
  if (error) throw error;
}

$("tab-feed").onclick = () => showTab("feed");
$("feed-more").onclick = () => {
  feedLimit += FEED_PAGE;
  loadFeed();
};

$("post-new").onclick = () => {
  $("post-form").reset();
  pendingPhotos = [];
  renderPreviews();
  $("post-status").textContent = "";
  $("post-submit").disabled = false;
  const select = $("post-book");
  select.replaceChildren(el("option", { value: "" }, "– kein Buch –"));
  for (const b of [...myLibrary].sort((a, c) => collator.compare(a.title, c.title))) {
    select.append(el("option", { value: b.id }, b.title));
  }
  $("post-book-btn").textContent = "– kein Buch –";
  $("post-dialog").showModal();
};
// Buch zum Eintrag verknüpfen: Suchfeld mit kurzer Trefferliste statt endlos langer Auswahl
$("post-book-btn").onclick = () => {
  const dlg = el("dialog", { className: "sheet series-pick top-sheet" });
  const close = () => { dlg.close(); dlg.remove(); };
  const q = el("input", { type: "search", placeholder: "Titel oder Autor:in suchen", autocomplete: "off" });
  const list = el("div", { className: "edition-list" });
  const pick = (id, title) => { $("post-book").value = id; $("post-book-btn").textContent = title; close(); };
  const render = () => {
    const needle = q.value.trim().toLowerCase();
    const hits = [...myLibrary].filter((b) => !needle || `${b.title} ${(b.authors || []).join(" ")}`.toLowerCase().includes(needle)).sort((x, y) => collator.compare(x.title, y.title)).slice(0, 25);
    const rows = hits.map((b) => {
      const row = el("button", { className: "edition-row", type: "button" }, el("span", {}, el("strong", {}, b.title), el("span", { className: "meta" }, (b.authors || []).join(", "))));
      row.onclick = () => pick(b.id, b.title);
      return row;
    });
    const none = el("button", { className: "edition-row", type: "button" }, el("span", {}, el("strong", {}, "– kein Buch –")));
    none.onclick = () => pick("", "– kein Buch –");
    list.replaceChildren(none, ...rows);
  };
  q.oninput = render;
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Schließen");
  cancel.onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  dlg.append(el("h3", {}, "Buch verknüpfen"), q, list, cancel);
  document.body.append(dlg);
  render();
  dlg.showModal();
  q.focus();
};
$("post-close").onclick = () => $("post-dialog").close();
$("post-photo-btn").onclick = () => $("post-photos").click();
$("post-photos").onchange = (event) => {
  const room = MAX_PHOTOS - pendingPhotos.length;
  pendingPhotos.push(...[...event.target.files].slice(0, room));
  event.target.value = "";
  renderPreviews();
};

$("post-form").onsubmit = async (event) => {
  event.preventDefault();
  const body = $("post-body").value.trim();
  if (!body) return;
  $("post-submit").disabled = true;
  $("post-status").textContent = pendingPhotos.length ? "Lade Fotos hoch …" : "Veröffentliche …";
  let uploaded = [];
  try {
    uploaded = await uploadPostPhotos(pendingPhotos);
    await createPost({
      title: $("post-title").value.trim() || null,
      body,
      images: uploaded,
      book_id: $("post-book").value || null,
    });
    $("post-dialog").close();
    feedLimit = FEED_PAGE;
    loadFeed();
  } catch (err) {
    if (uploaded.length) await sb.storage.from("post-images").remove(uploaded);
    $("post-status").textContent = "Das hat nicht geklappt: " + err.message;
    $("post-submit").disabled = false;
  }
};

// ---------- Eintrag bearbeiten ----------

let editPost = null;
let editRating = 0;

// Bewertung im Buch: mit dem Finger über die Sterne streichen füllt sie auf (auch halbe)
function makeRatingSwipe(initial, mark, onChange) {
  let value = initial || 0;
  let current = mark;
  const row = el("div", { className: "stars swipe-stars" });
  row.setAttribute("role", "slider");
  row.setAttribute("aria-label", "Bewertung");
  row.setAttribute("aria-valuemin", "0");
  row.setAttribute("aria-valuemax", "5");
  row.tabIndex = 0;
  // Sterne einmal anlegen und nur umfärben: Neuaufbau ließ die Seite beim Wischen nach oben springen
  const spans = [1, 2, 3, 4, 5].map(() => el("span", { className: "star" }));
  row.append(...spans);
  const draw = () => {
    row.setAttribute("aria-valuenow", String(value));
    spans.forEach((sp, i) => {
      const n = i + 1;
      const full = value >= n;
      const half = !full && value >= n - 0.5;
      sp.className = "star" + (full ? " on" : half ? " half" : "");
      sp.textContent = full || half ? current : current === "♥" ? "♡" : "☆";
    });
  };
  const fromX = (clientX) => {
    const r = row.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return current === "♥" ? Math.ceil(ratio * 5) : Math.max(0, Math.ceil(ratio * 10) / 2); // Herzen nur ganz
  };
  const set = (v) => {
    if (v === value) return;
    value = v;
    draw();
    onChange();
  };
  row.onpointerdown = (ev) => {
    ev.preventDefault(); // kein Fokus-Sprung der Seite
    row.setPointerCapture(ev.pointerId);
    set(fromX(ev.clientX));
  };
  row.onpointermove = (ev) => {
    if (row.hasPointerCapture(ev.pointerId)) set(fromX(ev.clientX));
  };
  row.onkeydown = (ev) => {
    if (ev.key === "ArrowRight") set(Math.min(5, value + 0.5));
    else if (ev.key === "ArrowLeft") set(Math.max(0, value - 0.5));
    else return;
    ev.preventDefault();
  };
  draw();
  const root = el("div", {}, row); // Zurücksetzen: ganz nach links wischen
  return {
    root,
    value: () => value,
    setMark: (m) => {
      current = m;
      if (m === "♥") value = Math.ceil(value);
      draw();
    },
  };
}

function renderEditStars() {
  const w = makeRatingSwipe(editRating, "★", () => (editRating = w.value()));
  $("edit-post-stars").replaceChildren(w.root);
}

function openEditPost(post) {
  editPost = post;
  editRating = post.rating || 0;
  $("edit-post-title").value = post.title || "";
  $("edit-post-title").hidden = !!post.auto;
  $("edit-post-body").value = post.body || "";
  $("edit-post-stars-wrap").hidden = !post.rating;
  if (post.rating) renderEditStars();
  $("edit-post-status").textContent = "";
  $("edit-post-submit").disabled = false;
  $("edit-post-dialog").showModal();
}
$("edit-post-close").onclick = () => $("edit-post-dialog").close();

$("edit-post-form").onsubmit = async (event) => {
  event.preventDefault();
  const body = $("edit-post-body").value.trim();
  if (!body || !editPost) return;
  $("edit-post-submit").disabled = true;
  $("edit-post-status").textContent = "Speichere …";
  const fields = { body };
  if (!editPost.auto) fields.title = $("edit-post-title").value.trim() || null;
  if (editPost.rating) fields.rating = editRating;
  const { error } = await sb.from("posts").update(fields).eq("id", editPost.id);
  if (error) {
    $("edit-post-status").textContent = "Das hat nicht geklappt: " + error.message;
    $("edit-post-submit").disabled = false;
    return;
  }
  $("edit-post-dialog").close();
  loadFeed();
};

// ---------- Buch abgeschlossen: Sterne + Bewertung ----------

let finishBook = null;
let finishRating = 0;
let finishPhotos = [];

function renderFinishStars() {
  const w = makeRatingSwipe(finishRating, "★", () => (finishRating = w.value()));
  $("finish-stars").replaceChildren(w.root);
}

let finishPrev = null;

function openFinishDialog(book, prev) {
  partyHold = true;
  finishPrev = prev || null;
  $("finish-undo").hidden = !finishPrev;
  finishBook = book;
  finishRating = book.entry.rating || 0;
  finishPhotos = [];
  $("finish-form").reset();
  $("finish-book").replaceChildren(
    el("div", { className: "row-cover" }, coverElement(book)),
    el("div", {}, el("div", { className: "title" }, book.title), el("div", { className: "author" }, book.authors.join(", ")))
  );
  renderFinishStars();
  renderPhotoList(finishPhotos, $("finish-previews"), $("finish-photo-btn"));
  $("finish-form").hidden = true;
  $("finish-choice").hidden = false;
  $("finish-status").textContent = "";
  $("finish-submit").disabled = false;
  $("finish-dialog").showModal();
}

// Sterne auch in der eigenen Bibliothek speichern
async function applyFinishRating() {
  if (!finishRating) return;
  await saveEntry(finishBook, { ...finishBook.entry, rating: finishRating });
  await reloadMyLibrary();
  renderLibrary();
  renderHome();
}

function finishDone() {
  $("finish-dialog").close();
  showTab("feed"); // Beitrag auf der Pinnwand ansehen
  releaseParty();
}

function finishSkip() {
  $("finish-dialog").close();
  releaseParty();
}
$("finish-close").onclick = finishSkip;
$("finish-skip").onclick = finishSkip;
// Versehentlich abgeschlossen: Buch bleibt unter "Ich lese gerade"
$("finish-undo").onclick = async () => {
  if (!finishPrev) return;
  $("finish-undo").disabled = true;
  try {
    const cur = myLibrary.find((b) => b.id === finishBook.id) || finishBook;
    await saveEntry(cur, { ...cur.entry, status: finishPrev.status, finishedAt: finishPrev.finishedAt, progress: finishPrev.progress });
    await reloadMyLibrary();
    renderLibrary();
    renderHome();
    $("finish-dialog").close();
    partyHold = false;
  } catch (err) {
    $("finish-status").textContent = "Zurück hat nicht geklappt: " + err.message;
  }
  $("finish-undo").disabled = false;
};
$("finish-write").onclick = () => {
  $("finish-choice").hidden = true;
  $("finish-form").hidden = false;
  $("finish-status").textContent = "";
  $("finish-text").focus();
};
$("finish-back").onclick = () => {
  $("finish-form").hidden = true;
  $("finish-choice").hidden = false;
};
$("finish-photo-btn").onclick = () => $("finish-photos").click();
$("finish-photos").onchange = (event) => {
  finishPhotos.push(...[...event.target.files].slice(0, MAX_PHOTOS - finishPhotos.length));
  event.target.value = "";
  renderPhotoList(finishPhotos, $("finish-previews"), $("finish-photo-btn"));
};

// Option 2: nur Sterne -> automatischer Beitrag "<Name> hat <Buch> abgeschlossen."
$("finish-stars-only").onclick = async () => {
  if (!finishRating) {
    $("finish-status").textContent = "Bitte wähle zuerst Sterne aus.";
    return;
  }
  $("finish-status").textContent = "Veröffentliche …";
  try {
    await applyFinishRating();
    const { data: existing } = await sb.from("posts").select("id").eq("user_id", me.id).eq("book_id", finishBook.id).eq("auto", true).is("auto_kind", null).limit(1);
    if (existing && existing.length) {
      const { error } = await sb.from("posts").update({ rating: finishRating }).eq("id", existing[0].id);
      if (error) throw error;
      finishDone();
      return;
    }
    await createPost({
      body: `${me.display_name} hat „${finishBook.title}“ abgeschlossen.`,
      book_id: finishBook.id,
      rating: finishRating,
      auto: true,
      started_at: finishBook.entry.startedAt || null,
      finished_at: finishBook.entry.finishedAt || null,
    });
    finishDone();
  } catch (err) {
    $("finish-status").textContent = "Das hat nicht geklappt: " + err.message;
  }
};

// Option 1: eigene Bewertung mit Überschrift, Text, Fotos und Sternen
$("finish-form").onsubmit = async (event) => {
  event.preventDefault();
  const body = $("finish-text").value.trim();
  if (!body) return;
  $("finish-submit").disabled = true;
  $("finish-status").textContent = finishPhotos.length ? "Lade Fotos hoch …" : "Veröffentliche …";
  let uploaded = [];
  try {
    uploaded = await uploadPostPhotos(finishPhotos);
    await createPost({
      title: $("finish-headline").value.trim() || `Meine Bewertung zu „${finishBook.title}“`,
      body,
      images: uploaded,
      book_id: finishBook.id,
      rating: finishRating || null,
      started_at: finishBook.entry.startedAt || null,
      finished_at: finishBook.entry.finishedAt || null,
    });
    await applyFinishRating();
    finishDone();
  } catch (err) {
    if (uploaded.length) await sb.storage.from("post-images").remove(uploaded);
    $("finish-status").textContent = "Das hat nicht geklappt: " + err.message;
    $("finish-submit").disabled = false;
  }
};

// ---------- Verbindung ----------

function renderFriendPanel() {
  $("my-code").textContent = me.invite_code;
  $("friend-info").textContent = friend
    ? `Verbunden mit ${friend.display_name}.`
    : "Noch nicht verbunden. Schick deiner Freundin deinen Code oder gib hier ihren ein.";
  $("connect-form").hidden = !!friend;
  $("friend-connect").hidden = !!friend; // ist verbunden: Einladungscode wird nicht mehr gebraucht
}

$("connect-form").onsubmit = async (event) => {
  event.preventDefault();
  $("friend-status").textContent = "Verbinde …";
  const { error } = await sb.rpc("connect_with_code", { code: $("friend-code").value });
  if (error) {
    $("friend-status").textContent = error.message;
    return;
  }
  await loadFriend();
  $("friend-status").textContent = "";
  renderFriendPanel();
};


// ---------- BookClub: Buddy Read ----------

// Startbestand (wird einmalig angelegt, wenn noch kein Buddy Read existiert): [Suche, Status, Autorenname]
const TRACKER_YEAR = "2027";
const BUDDY_SEED = [
  ["Iron Flame Rebecca Yarros", "active", "yarros"],
  ["Emma Jane Austen", "proposed", "austen"],
];

const LOCK_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
let buddy = { reads: [], votes: [], comments: [], locked: [], friendLib: [] };
let buddySeeding = false;
let buddyFlowIdx = 0; // zuletzt gezeigtes Buch im Next-Read-Karussell
const libOf = (list, book) => (list || []).find((x) => x.id === book.id || sameBook(x, book));

function currentPage(b) {
  if (!b || !b.entry) return 0;
  const e = b.entry;
  if (e.status === "read") return Infinity;
  if (e.progressMode === "percent" && pagesOf(b)) return Math.round(((e.progressPercent || 0) / 100) * pagesOf(b));
  if (e.progressMode === "chapter" && e.chaptersTotal && pagesOf(b)) return Math.round(((e.progressChapter || 0) / e.chaptersTotal) * pagesOf(b));
  return e.progress || 0;
}

async function seedBuddy() {
  if (buddySeeding) return;
  buddySeeding = true;
  try {
    for (const [query, status, authorPart] of BUDDY_SEED) {
      const found = await searchBooks(query, "de");
      const book = found.find((b) => b.authors.join(" ").toLowerCase().includes(authorPart) && b.cover) || found.find((b) => b.authors.join(" ").toLowerCase().includes(authorPart)) || found[0];
      if (!book) continue;
      const { error: be } = await sb.from("books").upsert(bookToDb(book), { onConflict: "id", ignoreDuplicates: true });
      if (be) throw be;
      const { error } = await sb.from("buddy_reads").upsert({ book_id: book.id, status, proposed_by: me.id }, { onConflict: "book_id", ignoreDuplicates: true });
      if (error) throw error;
    }
  } finally {
    buddySeeding = false;
  }
}

// Vorschläge ohne Doppelte (dasselbe Buch in anderer Ausgabe nur einmal) und ohne den aktuellen Buddy Read
function buddyProposals() {
  const active = buddy.reads.find((r) => r.status === "active");
  const out = [];
  for (const r of buddy.reads.filter((x) => x.status === "proposed").sort((x, y) => (x.rank ?? 999) - (y.rank ?? 999) || (x.created_at < y.created_at ? -1 : 1))) {
    if (active && sameBook(active.book, r.book)) continue;
    if (out.some((q) => sameBook(q.book, r.book))) continue;
    out.push(r);
  }
  return out;
}

// Gesamtreihenfolge der Vorschläge: jede Person ordnet für sich, Platz 1 gibt die meisten Punkte, die Punkte werden addiert
function buddyRanking(list) {
  const n = list.length;
  const fid = friend && friend.id;
  const rowOf = (p, uid) => buddy.ranks.find((x) => x.read_id === p.id && x.user_id === uid);
  const posMap = (uid) => {
    const sorted = [...list].sort((a, b) => {
      const ra = rowOf(a, uid), rb = rowOf(b, uid);
      return (ra ? ra.pos : 1e6) - (rb ? rb.pos : 1e6) || (a.created_at < b.created_at ? -1 : 1);
    });
    return new Map(sorted.map((p, i) => [p.id, i + 1]));
  };
  const has = (uid) => !!uid && list.some((p) => rowOf(p, uid));
  const mineHas = has(me.id), theirHas = has(fid);
  const mp = posMap(me.id), tp = posMap(fid);
  const rows = list.map((p) => {
    const m = mp.get(p.id), t = tp.get(p.id);
    return { p, m, t, pts: (mineHas ? n - m + 1 : 0) + (theirHas ? n - t + 1 : 0), firsts: (mineHas && m === 1 ? 1 : 0) + (theirHas && t === 1 ? 1 : 0) };
  });
  rows.sort((a, b) => b.pts - a.pts || b.firsts - a.firsts || (a.p.rank ?? 999) - (b.p.rank ?? 999) || (a.p.created_at < b.p.created_at ? -1 : 1));
  return { rows, mineHas, theirHas, n };
}

async function loadBuddy(light = false) {
  let res = await sb.from("buddy_reads").select("id, book_id, status, proposed_by, created_at, rank, books(*)").order("created_at");
  if (res.error) throw res.error;
  if (!res.data.length) {
    await seedBuddy();
    res = await sb.from("buddy_reads").select("id, book_id, status, proposed_by, created_at, rank, books(*)").order("created_at");
    if (res.error) throw res.error;
  }
  buddy.reads = res.data.map((r) => ({ ...r, book: dbToBook(r.books) }));
  const [votes, comments, ranks] = await Promise.all([
    sb.from("buddy_votes").select("read_id, user_id, vote"),
    sb.from("buddy_comments").select("id, read_id, user_id, body, page, created_at").order("created_at", { ascending: false }),
    sb.from("buddy_ranks").select("read_id, user_id, pos"),
  ]);
  buddy.votes = votes.data || [];
  buddy.ranks = ranks.error ? [] : ranks.data || [];
  buddy.comments = comments.data || [];
  // Gesperrte Kommentare der anderen Person (nur Seite und Anzahl, der Text wird von der Datenbank nicht ausgeliefert)
  if (!light) buddy.locked = [];
  const act = buddy.reads.find((r) => r.status === "active");
  if (act && !light) {
    try {
      const { data } = await sb.rpc("buddy_locked_counts", { p_read: act.id });
      buddy.locked = (data || []).map((r) => ({ page: Number(r.page), n: Number(r.n) }));
    } catch (e) {}
  }
  if (light && buddy.friendLib) return; // schneller Pfad: die Bibliothek der Freundin bleibt, wie sie ist
  try {
    buddy.friendLib = friend ? await fetchLibrary(friend.id) : [];
  } catch (e) {
    buddy.friendLib = [];
  }
}


function isBuddyBook(bookId) {
  return buddy.reads.some((r) => r.status === "active" && r.book_id === bookId);
}

// Aktiver Buddy Read landet einmalig automatisch unter "Ich lese gerade"
async function ensureBuddyInLibrary() {
  const active = buddy.reads.find((r) => r.status === "active");
  if (!active) return false;
  const key = "coread-buddy-joined-" + active.id;
  try {
    if (localStorage.getItem(key)) return false;
  } catch (e) {}
  const mine = myLibrary.find((b) => b.id === active.book_id);
  if (mine && (mine.entry.status === "reading" || mine.entry.status === "read")) {
    try { localStorage.setItem(key, "1"); } catch (e) {}
    return false;
  }
  const base = mine ? mine.entry : { owned: false, audiobook: false, finishedAt: null, progress: null, rating: null };
  await saveEntry(mine || active.book, { ...base, status: "reading", startedAt: (mine && mine.entry.startedAt) || todayLocal() });
  try { localStorage.setItem(key, "1"); } catch (e) {}
  await reloadMyLibrary();
  return true;
}

async function syncBuddy() {
  try {
    await loadBuddy();
    if (await ensureBuddyInLibrary()) renderHome();
    else renderHome();
  } catch (e) {}
}

function buddyProgressRow(label, lib) {
  const row = el("div", { className: "buddy-prog" });
  const head = el("div", { className: "buddy-prog-head" }, el("strong", {}, label));
  if (!lib || !lib.entry || (!lib.entry.status && lib.entry.progress == null)) {
    const empty = el("div", { className: "bar-fill" });
    empty.style.width = "0%";
    row.append(head, el("div", { className: "bar" }, empty), el("div", { className: "meta" }, "0 % · noch nicht begonnen"));
    return row;
  }
  if (lib.entry.status === "read") {
    const full = el("div", { className: "bar-fill" });
    full.style.width = "100%";
    row.append(head, el("div", { className: "bar" }, full), el("div", { className: "meta" }, "Fertig gelesen"));
    return row;
  }
  const info = progressInfo(lib);
  const fill = el("div", { className: "bar-fill" });
  fill.style.width = info.pct + "%";
  row.append(head, el("div", { className: "bar" }, fill), el("div", { className: "meta" }, info.text));
  return row;
}

function buddyCover(book) {
  const own = myLibrary.find((b) => b.id === book.id);
  return coverElement(own ? { ...book, cover: own.cover } : book);
}


function buddySeenAt(readId) {
  try {
    return localStorage.getItem("coread-buddy-seen-" + readId) || "1970-01-01T00:00:00Z";
  } catch (e) {
    return "1970-01-01T00:00:00Z";
  }
}


async function renderBuddyThread() {
  const box = $("buddy-thread");
  try {
    await loadBuddy();
  } catch (err) {
    box.replaceChildren(el("p", { className: "meta" }, "Konnte nicht geladen werden: " + err.message));
    return;
  }
  const active = buddy.reads.find((r) => r.status === "active");
  if (!active) {
    $("buddy-title").textContent = "Buddy Read";
    box.replaceChildren(el("p", { className: "meta" }, "Gerade läuft kein Buddy Read."));
    $("buddy-composer").hidden = true;
    return;
  }
  $("buddy-composer").hidden = false;
  const book = active.book;
  $("buddy-title").textContent = book.title;
  const nick = friendNick || "deine Freundin";
  const mine = myLibrary.find((b) => b.id === book.id);
  const myPage = currentPage(mine);
  const total = (mine && mine.pages) || book.pages || 0;
  const pctText = (p) => (total ? ` (${Math.min(100, Math.round((p / total) * 100))} %)` : "");
  const pageIn = $("buddy-page");
  if (pageIn.dataset.read !== active.id) {
    pageIn.value = Number.isFinite(myPage) && myPage > 0 ? String(myPage) : "";
    pageIn.dataset.read = active.id;
  }

  const comments = buddy.comments.filter((c) => c.read_id === active.id).sort((a, b) => ((a.page ?? -1) - (b.page ?? -1)) || (a.created_at < b.created_at ? -1 : 1));
  if (!comments.length && !buddy.locked.length) {
    box.replaceChildren(el("p", { className: "meta" }, "Noch keine Kommentare. Schreib den ersten unten."));
    return;
  }
  const seen = buddySeenAt(active.id);
  // Nach Seite gruppieren (wie im Buch), verdeckte Kommentare einer Seite zu einer Karte bündeln
  const groups = new Map();
  for (const c of comments) {
    const key = c.page == null ? "all" : String(c.page);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const out = [];
  for (const l of buddy.locked) if (!groups.has(String(l.page))) groups.set(String(l.page), []);
  const keys = [...groups.keys()].sort((x, y) => (x === "all" ? -1 : y === "all" ? 1 : Number(x) - Number(y)));
  for (const key of keys) {
    const list = groups.get(key);
    const page = key === "all" ? null : Number(key);
    const title = page == null ? "Allgemein" : `Seite ${page}${pctText(page)}`;
    const lockedN = page == null ? 0 : (buddy.locked.find((l) => l.page === page) || { n: 0 }).n;
    const card = el("div", { className: "buddy-group" }, el("div", { className: "buddy-group-title" }, title));
    for (const c of list) {
      const own = c.user_id === me.id;
      const item = el("div", { className: "buddy-comment" + (own ? " own" : "") });
      const bBody = el("div", { className: "buddy-body" }, c.body);
      item.append(commentHead(`${own ? "Du" : nick} · ${new Date(c.created_at).toLocaleDateString("de-DE")}${!own && c.created_at > seen ? " · neu" : ""}`, own,
        (editBtn) => { editBtn.disabled = true; editCommentInline(bBody, c, "buddy_comments", 1000, () => renderBuddyThread()); },
        async () => {
          if (!(await askConfirm("Kommentar löschen?"))) return;
          await sb.from("buddy_comments").delete().eq("id", c.id);
          renderBuddyThread();
        }), bBody);
      card.append(item);
    }
    if (lockedN) {
      const lock = el("div", { className: "buddy-lock" });
      lock.innerHTML = LOCK_SVG;
      lock.append(
        el("span", { className: "buddy-lock-text" }, el("strong", {}, lockedN === 1 ? "1 Kommentar gesperrt" : `${lockedN} Kommentare gesperrt`), el("span", { className: "meta" }, `Er wird sichtbar, sobald du Seite ${page}${pctText(page)} erreichst.`))
      );
      card.append(lock);
    }
    out.push(card);
  }
  box.replaceChildren(...out);
  // Beim Ansehen gelten Kommentare als gelesen
  const newest = comments.reduce((m, c) => (c.created_at > m ? c.created_at : m), seen);
  try {
    localStorage.setItem("coread-buddy-seen-" + active.id, newest);
  } catch (e) {}
}

$("buddy-composer").onsubmit = async (event) => {
  event.preventDefault();
  const active = buddy.reads.find((r) => r.status === "active");
  const area = $("buddy-text");
  if (!active || !area.value.trim()) return;
  const send = $("buddy-send");
  send.disabled = true;
  const pageVal = $("buddy-page").value;
  const { error } = await sb.from("buddy_comments").insert({ read_id: active.id, body: area.value.trim(), page: pageVal === "" ? null : Math.max(0, Math.round(Number(pageVal))) });
  send.disabled = false;
  if (error) {
    alert("Das hat nicht geklappt: " + error.message);
    return;
  }
  area.value = "";
  renderBuddyThread();
};
$("buddy-back").onclick = () => showTab("buddyhub");
$("series-back").onclick = () => showTab(seriesFriendView ? "friend" : "home");

// Nach einem Fortschritts-Update: sind Kommentare der anderen Person freigeschaltet worden?
async function checkBuddyUnlocks(bookId, beforePage) {
  try {
    await loadBuddy();
    const active = buddy.reads.find((r) => r.status === "active" && r.book_id === bookId);
    if (!active) return;
    const now = currentPage(myLibrary.find((b) => b.id === bookId));
    const count = buddy.comments.filter((c) => c.read_id === active.id && c.user_id !== me.id && c.page != null && c.page > beforePage && c.page <= now).length;
    if (!count) return;
    $("unlock-text").textContent = count === 1 ? "1 neuer Kommentar freigeschaltet" : `${count} neue Kommentare freigeschaltet`;
    $("unlock-dialog").showModal();
  } catch (e) {}
}
$("unlock-open").onclick = () => {
  $("unlock-dialog").close();
  showTab("buddy");
};
$("unlock-close").onclick = () => $("unlock-dialog").close();

function libPct(lib) {
  if (!lib || !lib.entry) return 0;
  if (lib.entry.status === "read") return 100;
  if (lib.entry.status !== "reading" && lib.entry.progress == null) return 0;
  return progressInfo(lib).pct || 0;
}

function libLabel(lib) {
  if (!lib || !lib.entry || (!lib.entry.status && lib.entry.progress == null)) return "0 % · S. 0";
  if (lib.entry.status === "read") return "100 % · fertig";
  const info = progressInfo(lib);
  const page = currentPage(lib);
  return `${info.pct} % · S. ${Number.isFinite(page) && page > 0 ? page : 0}`;
}

const BUDDY_MAX = 5; // so viele Vorschläge dürfen unter Next Read stehen
const BUDDY_FULL = true; // Next Read und Tracker sind seit 14.12. aus der Anzeige genommen, kommen später an neuem Platz zurück

// Statistik und Buddy Read teilen sich eine Kachel; Chips wechseln, die Wahl wird gemerkt
function paintDuo() {
  const e = $("duo-empty");
  if (e) e.hidden = !!$("buddy").children.length;
}

async function renderBuddy(mode) {
  const box = $("buddy");
  let first = !buddy.reads.length;
  if (first && BUDDY_FULL) box.replaceChildren(el("p", { className: "meta" }, "Lade Buddy Read …"));
  try {
    if (mode !== "local") await loadBuddy(mode === "light");
  } catch (err) {
    box.replaceChildren(...(BUDDY_FULL ? [el("h3", {}, "Buddy Read"), el("p", { className: "meta" }, "Konnte nicht geladen werden: " + err.message)] : []));
    paintDuo();
    return;
  }
  try {
    if (await ensureBuddyInLibrary()) renderHome();
  } catch (e) {}
  const nick = friendNick || "deine Freundin";
  const active = buddy.reads.find((r) => r.status === "active");
  // Dasselbe Buch (z. B. andere Ausgabe) nur einmal zeigen; auch nicht, wenn es schon der aktuelle Buddy Read ist
  const proposals = [];
  for (const r of buddy.reads.filter((x) => x.status === "proposed").sort((x, y) => (x.rank ?? 999) - (y.rank ?? 999) || (x.created_at < y.created_at ? -1 : 1))) {
    if (active && sameBook(active.book, r.book)) continue;
    if (proposals.some((q) => sameBook(q.book, r.book))) continue;
    proposals.push(r);
  }
  const rankInfo = buddyRanking(proposals);
  box.replaceChildren();

  // --- aktuelles Buch: kompakte weiße Karte mit gemeinsamem Lesepfad ---
  if (active) {
    const b = active.book;
    const mine = myLibrary.find((x) => x.id === b.id);
    const theirs = buddy.friendLib.find((x) => x.id === b.id);
    const myPct = libPct(mine);
    const theirPct = libPct(theirs);
    const myPage = currentPage(mine);
    const total = (mine && mine.pages) || b.pages || 0;
    const day = Math.max(1, Math.floor((Date.now() - new Date(active.created_at).getTime()) / 86400000) + 1);

    // Groß/klein umschalten (wie bei "Ich lese gerade" auf der Startseite)
    let big = false;
    try { big = localStorage.getItem("coread-buddy-big") === "1"; } catch (e) {}
    const chevDown = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>';
    const chevUp = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15l7-7 7 7"/></svg>';
    const toggle = el("button", { className: "hero-toggle bcard-toggle", type: "button" });
    const card = el("div", { className: "bcard" + (big ? " big" : "") });
    const paintToggle = () => {
      toggle.innerHTML = big ? chevUp : chevDown;
      toggle.setAttribute("aria-label", big ? "Buddy Read kompakt anzeigen" : "Buddy Read groß anzeigen");
      card.classList.toggle("big", big);
    };
    toggle.onclick = () => {
      big = !big;
      try { localStorage.setItem("coread-buddy-big", big ? "1" : "0"); } catch (e) {}
      paintToggle();
    };
    paintToggle();
    const cover = el("div", { className: "bcard-cover" });
    cover.append(buddyCover(b));
    cover.onclick = () => showDetail(mine || b, false);
    const head = el(
      "div",
      { className: "bcard-head" },
      el("div", { className: "bcard-titleline" }, el("div", { className: "bcard-title" }, b.title), toggle),
      el("div", { className: "meta" }, b.authors.join(", "), el("span", { className: "bcard-day" }, ` · Tag ${day}`))
    );

    // Fortschritt: zwei Balken (du und die Freundin)
    const initial = (name) => ((name || "?").trim()[0] || "?").toUpperCase();
    const trackBox = el("div", {});
    const statsBox = el("div", {});
    const buildBars = () => {
      const row = (cls, name, pct, label) => {
        const fill = el("div", { className: "bbar-fill " + cls });
        fill.style.width = pct + "%";
        const bar = el("div", { className: "bbar" }, el("div", { className: "bbar-bg" }, fill));
        return el("div", { className: "bbar-row" }, el("div", { className: "btrack-mark bbar-badge " + cls }, initial(name)), bar, el("span", { className: "bbar-text" }, label));
      };
      const wrap = el("div", { className: "bbars" }, row("mine", me.display_name, myPct, libLabel(mine)), row("friend", friend ? friend.display_name : nick, theirPct, libLabel(theirs)));
      return { track: wrap, stats: null };
    };
    trackBox.replaceChildren(buildBars().track);
    const topRow = el("div", { className: "bcard-top" }, cover, el("div", { className: "bcard-main" }, head, trackBox));
    card.append(topRow, statsBox);


    // Update + Kommentare in einer Zeile
    const actions = el("div", { className: "bcard-actions" });
    if (!mine) {
      const add = el("button", { className: "btn", type: "button" }, "In meine Bibliothek");
      add.onclick = () => showDetail(b, false, { owned: false, status: "reading" });
      actions.append(add);
    } else if (mine.entry.status === "reading") {
      const { form, msg } = buildProgressForm(mine, {
        compact: true,
        onSaved: async () => {
          const before = currentPage(mine);
          await reloadMyLibrary();
          renderHome();
          renderBuddy();
          checkBuddyUnlocks(mine.id, before);
        },
      });
      actions.append(el("div", { className: "bcard-form" }, form, msg));
    }
    const others = buddy.comments.filter((c) => c.read_id === active.id && c.user_id !== me.id);
    const seen = buddySeenAt(active.id);
    const fresh = others.filter((c) => c.created_at > seen && (c.page == null || c.page <= myPage)).length;
    const commentCount = buddy.comments.filter((c) => c.read_id === active.id).length + buddy.locked.reduce((s, l) => s + l.n, 0);
    const open = el("button", { className: "bcard-comments" + (fresh ? " has-new" : ""), type: "button" });
    open.setAttribute("aria-label", fresh ? `${commentCount} Kommentare, ${fresh} neu` : `${commentCount} Kommentare`);
    open.append(el("span", { className: "bcard-count" }, String(commentCount)));
    open.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.6-.8L3 21l1.9-5.4A8.4 8.4 0 1 1 21 11.5z"/></svg>');
    open.onclick = () => showTab("buddy");
    actions.append(open);
    card.append(actions);
    const back = el("button", { className: "bprop-x bcard-back", type: "button" }, "Doch noch nicht starten · zurück zu Next Read");
    back.onclick = async () => {
      if (!(await askConfirm(`„${b.title}“ wieder unter Next Read stellen? Bibliothek und Kommentare bleiben unverändert.`))) return;
      const others = buddy.reads.filter((x) => x.status === "proposed").sort((x, y) => (x.rank ?? 999) - (y.rank ?? 999));
      await sb.from("buddy_reads").update({ status: "proposed", rank: 1 }).eq("id", active.id);
      await Promise.all(others.map((x, i) => sb.from("buddy_reads").update({ rank: i + 2 }).eq("id", x.id)));
      buddyFlowIdx = 0;
      await renderBuddy();
      renderHome();
    };
    card.append(back);
    box.append(card);
  } else if (BUDDY_FULL) {
    const ready = proposals.length ? rankInfo.rows[0].p : null;
    const btns = el("div", { className: "hero-none-btns" });
    if (ready) {
      const go = el("button", { className: "btn", type: "button" }, "Starten");
      go.onclick = async () => { if (await askConfirm(`„${ready.book.title}“ als Buddy Read starten?`)) startProposal(ready); };
      btns.append(go);
    }
    box.append(
      el(
        "div",
        { className: "hero compact hero-none" },
        (() => {
          const ph = el("button", { className: "hero-cover hero-none-pick", type: "button" }, el("div", { className: "hero-none-ph" }, "+"));
          ph.setAttribute("aria-label", "Buddy Read aus Next Read wählen");
          ph.onclick = () => openStartPicker();
          return ph;
        })(),
        el(
          "div",
          { className: "hero-info" },
          el("div", { className: "hero-none-title" }, "Euer Buddy Read"),
          el("p", { className: "meta hero-none-sub" }, ready ? `Euer Platz 1: „${ready.book.title}“ kann starten.` : "Gerade läuft keiner. Schlagt unter Next Read mit + ein Buch vor."),
          btns
        )
      )
    );
  }
  if (!BUDDY_FULL) { paintDuo(); return; }
  const cuts = [box.children.length];

  // --- Rangliste: bis zu fünf Vorschläge, jede ordnet für sich, die Punkte ergeben die Reihenfolge ---
  const ranked = rankInfo.rows.map((r) => r.p);
  const head = el("div", { className: "bprop-head" }, el("span", {}, "Next Read:"));
  const tools = el("div", { className: "bprop-tools" });
  head.append(tools);
  if (ranked.length) {
    const sortBtn = el("button", { className: "bprop-sort", type: "button" }, "Reihenfolge");
    sortBtn.setAttribute("aria-label", rankInfo.mineHas ? "Meine Reihenfolge ändern" : "Meine Reihenfolge festlegen");
    sortBtn.onclick = () => openRankEditor();
    tools.append(sortBtn);
  }
  if (ranked.length < BUDDY_MAX) {
    const addBtn = el("button", { className: "bprop-add", type: "button" }, "+");
    addBtn.setAttribute("aria-label", "Buch vorschlagen");
    addBtn.onclick = () => {
      addKind = "buddy";
      $("import-open").hidden = true;
      $("add-title").textContent = "Buddy Read vorschlagen";
      $("add-query").value = "";
      $("add-status").textContent = "";
      $("add-dialog").showModal();
      showLibraryMatches();
      $("add-query").focus();
    };
    tools.append(addBtn);
  }
  box.append(head);
  if (!ranked.length) box.append(el("p", { className: "meta" }, "Noch keine Vorschläge. Mit + schlägst du ein Buch vor (bis zu fünf)."));
  // Karussell: das mittlere Buch ist am größten, die Nachbarn schrumpfen
  if (ranked.length) {
    const flow = el("div", { className: "bflow" });
    const items = ranked.map((p, i) => {
      const it = el("button", { className: "bflow-item", type: "button" });
      it.setAttribute("aria-label", `${p.book.title}: Details und Kommentare`);
      it.append(buddyCover(p.book), el("span", { className: "bgal-rank" }, String(i + 1)));
      it.onclick = () => openProposal(p.id);
      flow.append(it);
      return it;
    });
    const cap = el("div", { className: "bflow-cap" });
    let shown = -1;
    const paintCap = (i) => {
      if (i === shown) return;
      shown = i;
      buddyFlowIdx = i;
      const p = ranked[i];
      const row = rankInfo.rows[i];
      const both = rankInfo.mineHas && rankInfo.theirHas;
      const info = `Du: ${rankInfo.mineHas ? "Platz " + row.m : "offen"} · ${nick}: ${rankInfo.theirHas ? "Platz " + row.t : "offen"}`;
      const chip = el("span", { className: "bgal-chip " + (both ? "yes" : "") }, both ? `zusammen ${row.pts} Punkte` : !rankInfo.mineHas ? "du hast noch nicht sortiert" : !rankInfo.theirHas ? `wartet auf ${nick}` : "");
      const nC = buddy.comments.filter((c) => c.read_id === p.id).length;
      cap.replaceChildren(
        el("div", { className: "bflow-title" }, p.book.title),
        el("div", { className: "meta" }, p.book.authors.join(", ")),
        el("div", { className: "bflow-votes" }, el("span", { className: "meta" }, info), chip, ...(nC ? [el("span", { className: "bgal-cmt meta" }, `${nC} Kommentar${nC === 1 ? "" : "e"}`)] : []))
      );
    };
    const paintFlow = () => {
      const r = flow.getBoundingClientRect();
      const c = r.left + r.width / 2;
      let best = 0, bd = Infinity;
      items.forEach((it, i) => {
        const q = it.getBoundingClientRect();
        const w = it.offsetWidth || 90;
        const d = Math.abs(q.left + q.width / 2 - c);
        const k = Math.min(d / (w * 1.15), 1);
        it.style.transform = `scale(${(1 - k * 0.38).toFixed(3)})`;
        it.style.opacity = (1 - k * 0.45).toFixed(2);
        if (d < bd) { bd = d; best = i; }
      });
      paintCap(best);
    };
    flow.addEventListener("scroll", () => requestAnimationFrame(paintFlow), { passive: true });
    box.append(flow, el("div", { className: "bflow-board" }), cap);
    const start = Math.min(buddyFlowIdx, items.length - 1);
    requestAnimationFrame(() => {
      const it = items[start];
      flow.scrollLeft = it.offsetLeft - (flow.clientWidth - it.offsetWidth) / 2;
      paintFlow();
    });
    paintCap(start);
  }
  cuts.push(box.children.length);
  // --- Gemeinsam gelesen: abgeschlossene Buddy Reads wie im Bookjournal untereinander ---
  const doneAll = [];
  for (const r of buddy.reads.filter((x) => x.status === "done")) {
    if (doneAll.some((q) => sameBook(q.book, r.book))) continue;
    doneAll.push(r);
  }
  const lastRead = (r) => {
    const ds = [libOf(myLibrary, r.book), libOf(buddy.friendLib, r.book)].map((l) => l && l.entry && l.entry.finishedAt).filter(Boolean).sort();
    return ds.length ? ds[ds.length - 1] : (r.created_at || "").slice(0, 10);
  };
  doneAll.sort((x, y) => (lastRead(x) < lastRead(y) ? 1 : -1));
  const doneHead = el("div", { className: "bprop-head" }, el("span", {}, "Gemeinsam gelesen"));
  const doneAdd = el("button", { className: "bprop-add", type: "button" }, "+");
  doneAdd.setAttribute("aria-label", "Gemeinsam gelesenes Buch nachtragen");
  doneAdd.onclick = () => {
    addKind = "buddydone";
    $("import-open").hidden = true;
    $("add-title").textContent = "Gemeinsam gelesenes Buch nachtragen";
    $("add-query").value = "";
    $("add-status").textContent = "";
    $("add-dialog").showModal();
    showLibraryMatches();
    $("add-query").focus();
  };
  doneHead.append(doneAdd);
  box.append(doneHead);
  if (!doneAll.length) box.append(el("p", { className: "meta" }, "Noch keine gemeinsam gelesenen Bücher. Mit + trägst du eins nach."));
  const doneList = el("div", { className: "bdone-list" });
  for (const r of doneAll) {
    const row = el("button", { className: "bdone-item", type: "button" });
    row.setAttribute("aria-label", `${r.book.title}: Steckbrief öffnen`);
    row.append(el("div", { className: "bdone-cover" }, buddyCover(r.book)), el("div", { className: "bdone-text" }, el("div", { className: "bdone-title" }, r.book.title), el("div", { className: "meta" }, r.book.authors.join(", "))));
    row.onclick = () => openBuddyDone(r.id, "me");
    doneList.append(row);
  }
  box.append(doneList);

  cuts.push(box.children.length);
  // --- Tracker 2027: gelesene Bücher und Seiten, beide Konten zusammen ---
  const readIn = (lib) => (lib || []).filter((b) => b.entry && b.entry.status === "read" && b.entry.finishedAt && b.entry.finishedAt.startsWith(TRACKER_YEAR));
  const mineRead = readIn(myLibrary);
  const theirRead = readIn(buddy.friendLib);
  const pages = (list) => list.reduce((sum, b) => sum + (b.pages || 0), 0);
  const fmtN = (n) => n.toLocaleString("de-DE");
  const tile = (label, mineVal, theirVal) =>
    el(
      "div",
      { className: "btile" },
      el("div", { className: "btile-label" }, label),
      el("div", { className: "btile-number" }, fmtN(mineVal + theirVal)),
      el("div", { className: "btile-sub" }, `Du ${fmtN(mineVal)} · ${nick} ${fmtN(theirVal)}`)
    );
  box.append(
    el("div", { className: "btiles" }, tile(`Gelesene Bücher ${TRACKER_YEAR}`, mineRead.length, theirRead.length), tile(`Gelesene Seiten ${TRACKER_YEAR}`, pages(mineRead), pages(theirRead)))
  );
  buddyCuts = cuts;
  applyBuddyLayout();
}

// Rangliste per Finger/Maus verschieben (Ziehgriff links); speichert die neue Reihenfolge
function thumbSvg(up) {
  return up
      ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 11v9H4v-9h3zM7 11l4-8a2 2 0 0 1 2 2v4h5.5a2 2 0 0 1 2 2.3l-1.2 7a2 2 0 0 1-2 1.7H7"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 13V4h3v9h-3zM17 13l-4 8a2 2 0 0 1-2-2v-4H5.5a2 2 0 0 1-2-2.3l1.2-7a2 2 0 0 1 2-1.7H17"/></svg>';
}

async function startProposal(p) {
  const active = buddy.reads.find((r) => r.status === "active");
  if (active) await sb.from("buddy_reads").update({ status: "done" }).eq("id", active.id);
  await sb.from("buddy_reads").update({ status: "active", rank: null }).eq("id", p.id);
  if ($("prop-dialog").open) $("prop-dialog").close();
  renderBuddy();
}

// Steckbrief eines gemeinsam gelesenen Buchs: Zeitraum und Bewertung kommen aus der Bibliothek, Meinung, Lieblingscharakter und Lieblingszitat lassen sich mit dem Stift ändern
function openBuddyDone(id, who = "me", edit = false) {
  const r = buddy.reads.find((x) => x.id === id);
  if (!r) {
    if ($("bdone-dialog").open) $("bdone-dialog").close();
    return;
  }
  const book = r.book;
  const own = who === "me";
  const lib = libOf(own ? myLibrary : buddy.friendLib, book);
  const e = lib && lib.entry;
  const ownName = friendNick === "Lindi" ? "Zaza" : "Lindi";
  const otherName = friendNick || "Partnerin";
  const rows = [];

  const top = el("div", { className: "bdone-top" }, el("div", { className: "bdone-topcover" }, buddyCover(book)), el("div", {}, el("div", { className: "bdone-title" }, book.title), el("div", { className: "meta" }, book.authors.join(", "))));
  const chip = el("div", { className: "bd-chip" });
  for (const [w, label] of [["me", ownName], ["friend", otherName]]) {
    const b = el("button", { className: "who-opt" + (w === who ? " on" : ""), type: "button" }, label);
    b.setAttribute("aria-pressed", String(w === who));
    b.onclick = () => { if (w !== who) openBuddyDone(id, w); };
    chip.append(b);
  }
  rows.push(top, chip);

  const field = (label, node) => el("div", { className: "bd-field" }, el("div", { className: "bd-label" }, label), node);
  if (!e) {
    rows.push(el("p", { className: "meta" }, own ? "Das Buch ist noch nicht in deiner Bibliothek." : `${otherName} hat das Buch noch nicht in der Bibliothek.`));
    if (own) {
      const add = el("button", { className: "btn", type: "button" }, "In meine Bibliothek eintragen");
      add.onclick = () => {
        $("bdone-dialog").close();
        showDetail(book, false, { owned: false, status: "read" });
      };
      rows.push(el("div", { className: "actions" }, add));
    }
  } else if (edit && own) {
    const area = (value, max, rowsN) => {
      const t = el("textarea", { rows: rowsN, maxLength: max });
      t.value = value || "";
      return t;
    };
    const opinion = area(e.opinion, 300, 4);
    const spoiler = el("input", { type: "checkbox" });
    spoiler.checked = !!e.opinionSpoiler;
    const character = el("input", { type: "text", maxLength: 80 });
    character.value = e.favChar || "";
    const quote = area(e.favQuote, 300, 3);
    const msg = el("p", { className: "meta", role: "status" });
    const save = el("button", { className: "btn", type: "button" }, "Speichern");
    const cancel = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
    cancel.onclick = () => openBuddyDone(id, "me");
    save.onclick = async () => {
      save.disabled = true;
      msg.textContent = "Speichere …";
      try {
        await saveEntry(lib, { ...e, opinion: opinion.value.trim().slice(0, 300) || null, opinionSpoiler: spoiler.checked, favChar: character.value.trim() || null, favQuote: quote.value.trim().slice(0, 300) || null });
        await reloadMyLibrary();
        openBuddyDone(id, "me");
      } catch (err) {
        save.disabled = false;
        msg.textContent = "Das hat nicht geklappt: " + err.message;
      }
    };
    rows.push(
      field("Meinung", el("div", {}, opinion, el("label", { className: "check opinion-spoiler" }, spoiler, " ⚠ Enthält Spoiler"))),
      field("Lieblingscharakter", character),
      field("Lieblingszitat", quote),
      el("div", { className: "actions" }, save, cancel),
      msg
    );
  } else {
    const period = e.startedAt && e.finishedAt ? `${formatDate(e.startedAt)} – ${formatDate(e.finishedAt)}` : e.finishedAt ? `bis ${formatDate(e.finishedAt)}` : e.startedAt ? `ab ${formatDate(e.startedAt)}` : "kein Datum eingetragen";
    const op = e.opinion ? el("p", { className: "bd-text" }, `„${e.opinion}“`) : el("p", { className: "meta" }, "—");
    if (e.opinion && e.opinionSpoiler) {
      op.hidden = true;
      const show = el("button", { className: "btn secondary", type: "button" }, "⚠ Spoiler anzeigen");
      show.onclick = () => { op.hidden = false; show.hidden = true; };
      rows.push(field("Zeitraum", el("p", { className: "bd-text" }, period)), field("Bewertung", e.rating ? starNode(e.rating, "★", true) : el("p", { className: "meta" }, "—")), field("Meinung", el("div", {}, show, op)));
    } else {
      rows.push(field("Zeitraum", el("p", { className: "bd-text" }, period)), field("Bewertung", e.rating ? starNode(e.rating, "★", true) : el("p", { className: "meta" }, "—")), field("Meinung", op));
    }
    rows.push(
      field("Lieblingscharakter", e.favChar ? el("p", { className: "bd-text" }, e.favChar) : el("p", { className: "meta" }, "—")),
      field("Lieblingszitat", e.favQuote ? el("p", { className: "bd-text bd-quote" }, `„${e.favQuote}“`) : el("p", { className: "meta" }, "—"))
    );
    if (own) {
      const pen = el("button", { className: "bd-pen", type: "button", title: "Bearbeiten" });
      pen.setAttribute("aria-label", "Meinung, Lieblingscharakter und Lieblingszitat bearbeiten");
      pen.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
      pen.onclick = () => openBuddyDone(id, "me", true);
      top.append(pen);
    }
  }

  const del = el("button", { className: "bprop-x", type: "button" }, "Aus der Liste entfernen");
  del.onclick = async () => {
    if (!(await askConfirm("Dieses Buch aus „Gemeinsam gelesen“ entfernen? Die Bibliotheken bleiben unverändert."))) return;
    await sb.from("buddy_reads").delete().eq("id", r.id);
    $("bdone-dialog").close();
    renderBuddy();
  };
  rows.push(del);
  $("bdone-content").replaceChildren(...rows);
  if (!$("bdone-dialog").open) $("bdone-dialog").showModal();
}
$("bdone-close").onclick = () => $("bdone-dialog").close();

// Detailfenster eines Next-Read-Vorschlags: Reihenfolge, Abstimmung, kurze Debatte, Entfernen
function openProposal(id) {
  const proposed = buddyProposals();
  const info = buddyRanking(proposed);
  const ranked = info.rows.map((r) => r.p);
  const idx = ranked.findIndex((r) => r.id === id);
  if (idx < 0) {
    if ($("prop-dialog").open) $("prop-dialog").close();
    return;
  }
  const p = ranked[idx];
  const row = info.rows[idx];
  const nick = friendNick || "deine Freundin";
  const refresh = async () => {
    await renderBuddy("light");
    openProposal(id);
  };
  const place = (has, n) => (has ? `Platz ${n}` : "offen");
  const top = el("div", { className: "prop-top" }, el("div", { className: "bprop-cover" }, buddyCover(p.book)),
    el("div", {}, el("div", { className: "bprop-title" }, p.book.title), el("div", { className: "meta" }, p.book.authors.join(", ")), el("div", { className: "meta" }, `Gesamt Platz ${idx + 1} · Du: ${place(info.mineHas, row.m)} · ${nick}: ${place(info.theirHas, row.t)}`)));
  const rows = [top];
  const sortBtn = el("button", { className: "btn secondary", type: "button" }, "Meine Reihenfolge festlegen");
  sortBtn.onclick = () => openRankEditor();
  rows.push(el("div", { className: "actions" }, sortBtn));

  if (idx === 0 && !buddy.reads.some((r) => r.status === "active")) {
    const start = el("button", { className: "btn", type: "button" }, "Als Buddy Read starten");
    start.onclick = () => startProposal(p);
    rows.push(el("div", { className: "actions" }, start));
  }

  // Kurze Debatte (nutzt dieselben Kommentare wie der Buddy Read, ohne Seitenzahl)
  const list = el("div", { className: "prop-comments" });
  const cs = buddy.comments.filter((c) => c.read_id === p.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  if (!cs.length) list.append(el("p", { className: "meta" }, "Noch keine Kommentare. Warum dafür oder dagegen?"));
  for (const c of cs) {
    const mineC = c.user_id === me.id;
    const line = el("div", { className: "prop-comment" + (mineC ? " mine" : "") }, el("strong", {}, (mineC ? "Du" : nick) + ": "), c.body);
    if (mineC) {
      const x = el("button", { className: "bprop-x", type: "button" }, "löschen");
      x.onclick = async () => {
        await sb.from("buddy_comments").delete().eq("id", c.id);
        await refresh();
      };
      line.append(" ", x);
    }
    list.append(line);
  }
  const area = el("textarea", { rows: 2, maxLength: 300, placeholder: "Kurz begründen …" });
  area.setAttribute("aria-label", "Kommentar");
  const send = el("button", { className: "btn", type: "button" }, "Senden");
  send.onclick = async () => {
    const body = area.value.trim();
    if (!body) return;
    send.disabled = true;
    const { error } = await sb.from("buddy_comments").insert({ read_id: p.id, body });
    if (error) {
      send.disabled = false;
      return alert("Das hat nicht geklappt: " + error.message);
    }
    await refresh();
  };
  rows.push(el("div", { className: "pref-label" }, "Kommentar:"), list, area, el("div", { className: "actions" }, send));

  // Entfernen: beide dürfen einen Vorschlag wieder herausnehmen
  {
    const del = el("button", { className: "bprop-x", type: "button" }, p.proposed_by === me.id ? "Vorschlag zurückziehen" : "Vorschlag entfernen");
    del.onclick = async () => {
      if (!(await askConfirm("Vorschlag entfernen?"))) return;
      await sb.from("buddy_reads").delete().eq("id", p.id);
      $("prop-dialog").close();
      renderBuddy("light");
    };
    rows.push(del);
  }
  $("prop-content").replaceChildren(...rows);
  if (!$("prop-dialog").open) $("prop-dialog").showModal();
}
$("prop-close").onclick = () => $("prop-dialog").close();

// Buddy Read starten: eines der Next-Read-Bücher in der Reihenfolge der Punkte wählen
function openStartPicker() {
  const info = buddyRanking(buddyProposals());
  const both = info.mineHas && info.theirHas;
  const list = el("div", { className: "rk-list" });
  info.rows.forEach((r, i) => {
    const row = el("button", { className: "rk-row rk-pick", type: "button" });
    row.append(
      el("div", { className: "rk-pos" }, String(i + 1)),
      el("div", { className: "rk-cover" }, buddyCover(r.p.book)),
      el("div", { className: "rk-text" }, el("div", { className: "rk-title" }, r.p.book.title), el("div", { className: "meta" }, r.p.book.authors.join(", ") + (both ? ` · ${r.pts} Punkte` : "")))
    );
    row.onclick = async () => {
      if (!(await askConfirm(`„${r.p.book.title}“ als Buddy Read starten?`))) return;
      await startProposal(r.p);
    };
    list.append(row);
  });
  $("prop-content").replaceChildren(
    el("div", { className: "bprop-title" }, "Buddy Read starten"),
    el("p", { className: "meta" }, info.rows.length ? "Wähle eines eurer Next-Read-Bücher. Die Reihenfolge entspricht der aktuellen Wertung." : "Noch keine Vorschläge. Schlagt unter Next Read mit + ein Buch vor."),
    list
  );
  if (!$("prop-dialog").open) $("prop-dialog").showModal();
}

// Persönliche Reihenfolge der Next-Read-Vorschläge: mit Pfeilen sortieren, Platz 1 = größte Wunschkandidatin
function openRankEditor() {
  const proposed = buddyProposals();
  const info = buddyRanking(proposed);
  const n = proposed.length;
  const myRow = (p) => buddy.ranks.find((x) => x.read_id === p.id && x.user_id === me.id);
  const isNew = new Set(info.mineHas ? proposed.filter((p) => !myRow(p)).map((p) => p.id) : []);
  const order = [...proposed].sort((a, b) => {
    const ra = myRow(a), rb = myRow(b);
    return (ra ? ra.pos : 1e6) - (rb ? rb.pos : 1e6) || (a.created_at < b.created_at ? -1 : 1);
  });
  // Ziehen: die Zahl links ist der Griff; die anderen Zeilen rücken live nach
  const startDrag = (e, i, rowEls) => {
    e.preventDefault();
    const handle = e.currentTarget;
    const me0 = rowEls[i];
    const h = me0.getBoundingClientRect().height + 8;
    const y0 = e.clientY;
    const nRows = rowEls.length;
    let t = i;
    handle.setPointerCapture(e.pointerId);
    me0.classList.add("rk-drag");
    rowEls.forEach((r, j) => { if (j !== i) r.style.transition = "transform .15s"; });
    const move = (ev) => {
      const dy = ev.clientY - y0;
      me0.style.transform = `translateY(${dy}px)`;
      t = Math.max(0, Math.min(nRows - 1, i + Math.round(dy / h)));
      rowEls.forEach((r, j) => {
        if (j === i) return;
        const shift = i < t && j > i && j <= t ? -h : i > t && j >= t && j < i ? h : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (t !== i) {
        const [m] = order.splice(i, 1);
        order.splice(t, 0, m);
      }
      paint();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  const paint = () => {
    const list = el("div", { className: "rk-list" });
    const rowEls = [];
    order.forEach((p, i) => {
      const up = el("button", { className: "rk-btn", type: "button" }, "↑");
      const down = el("button", { className: "rk-btn", type: "button" }, "↓");
      up.setAttribute("aria-label", "Nach oben");
      down.setAttribute("aria-label", "Nach unten");
      up.disabled = i === 0;
      down.disabled = i === order.length - 1;
      const swap = (k) => { [order[i], order[i + k]] = [order[i + k], order[i]]; paint(); };
      up.onclick = () => swap(-1);
      down.onclick = () => swap(1);
      const grip = el("div", { className: "rk-pos rk-grip" }, el("span", {}, String(i + 1)), el("span", { className: "rk-lines" }, "≡"));
      grip.setAttribute("aria-label", "Zum Verschieben ziehen");
      grip.onpointerdown = (ev) => startDrag(ev, i, rowEls);
      const rowEl = el(
          "div",
          { className: "rk-row" },
          grip,
          el("div", { className: "rk-cover" }, buddyCover(p.book)),
          el("div", { className: "rk-text" }, el("div", { className: "rk-title" }, p.book.title, ...(isNew.has(p.id) ? [el("span", { className: "rk-new" }, "neu")] : [])), el("div", { className: "meta" }, `${n - i} Punkt${n - i === 1 ? "" : "e"}`)),
          up,
          down
        );
      rowEls.push(rowEl);
      list.append(rowEl);
    });
    const save = el("button", { className: "btn", type: "button" }, "Reihenfolge speichern");
    save.onclick = async () => {
      save.disabled = true;
      const { error } = await sb.from("buddy_ranks").upsert(order.map((p, i) => ({ read_id: p.id, user_id: me.id, pos: i + 1 })), { onConflict: "read_id,user_id" });
      if (error) {
        save.disabled = false;
        return alert(/buddy_ranks/.test(error.message) ? "Die Datenbank ist noch nicht vorbereitet (Migration 052)." : "Das hat nicht geklappt: " + error.message);
      }
      buddyFlowIdx = 0;
      const ids = new Set(order.map((p) => p.id));
      buddy.ranks = buddy.ranks.filter((x) => !(x.user_id === me.id && ids.has(x.read_id))).concat(order.map((p, i) => ({ read_id: p.id, user_id: me.id, pos: i + 1 })));
      $("prop-dialog").close();
      renderBuddy("local");
      updateHomeButton();
    };
    $("prop-content").replaceChildren(
      el("div", { className: "bprop-title" }, "Meine Reihenfolge"),
      el("p", { className: "meta" }, `Oben steht, was du am liebsten als Nächstes liest (${n} Punkte), unten das Letzte (1 Punkt). Die Punkte von dir und ${friendNick || "deiner Freundin"} werden zusammengezählt, wer vorne liegt, ist Next Read.`),
      list,
      el("div", { className: "actions" }, save)
    );
  };
  paint();
  if (!$("prop-dialog").open) $("prop-dialog").showModal();
}

// Drag and Drop in der Next-Read-Galerie: gedrückt halten, dann auf die Position eines anderen Buchs ziehen
let galDragging = false;
window.addEventListener("touchmove", (e) => { if (galDragging) e.preventDefault(); }, { passive: false });
function enableGalleryDrag(gal) {
  for (const item of gal.querySelectorAll(".bgal-item")) {
    const cover = item.querySelector(".bgal-cover");
    cover.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      const sx = e.clientX, sy = e.clientY;
      const startOrder = [...gal.children].map((c) => c.dataset.id).join();
      let dragging = false;
      const timer = setTimeout(() => {
        dragging = true;
        galDragging = true;
        item.classList.add("dragging");
      }, 300);
      const renumber = () => [...gal.children].forEach((c, i) => (c.querySelector(".bgal-rank").textContent = String(i + 1)));
      const move = (ev) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) end(true);
          return;
        }
        for (const other of gal.children) {
          if (other === item) continue;
          const r = other.getBoundingClientRect();
          if (ev.clientX > r.left && ev.clientX < r.right && ev.clientY > r.top && ev.clientY < r.bottom) {
            if (other.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) gal.insertBefore(item, other);
            else other.after(item);
            renumber();
            break;
          }
        }
      };
      const end = async (cancel) => {
        clearTimeout(timer);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        const was = dragging;
        dragging = false;
        galDragging = false;
        item.classList.remove("dragging");
        if (!was) return;
        // Antippen nach dem Ziehen nicht als Klick werten
        const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        cover.addEventListener("click", stop, { capture: true, once: true });
        setTimeout(() => cover.removeEventListener("click", stop, true), 400);
        const ids = [...gal.children].map((c) => c.dataset.id);
        if (ids.join() === startOrder) return;
        await Promise.all(ids.map((id, i) => sb.from("buddy_reads").update({ rank: i + 1 }).eq("id", id)));
        renderBuddy();
      };
      const up = () => end(false);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
  }
}

function enableRankDrag(list) {
  for (const grip of list.querySelectorAll(".bprop-grip")) {
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const row = grip.closest(".bprop");
      grip.setPointerCapture(e.pointerId);
      row.classList.add("dragging");
      const renumber = () => [...list.children].forEach((r, i) => (r.querySelector(".bprop-place").textContent = String(i + 1)));
      const move = (ev) => {
        for (const other of list.children) {
          if (other === row) continue;
          const r = other.getBoundingClientRect();
          const mid = r.top + r.height / 2;
          const rowAfter = other.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING;
          if (ev.clientY < mid && rowAfter) {
            list.insertBefore(row, other);
            renumber();
            break;
          }
          if (ev.clientY > mid && !rowAfter) {
            other.after(row);
            renumber();
            break;
          }
        }
      };
      const done = async () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", done);
        grip.removeEventListener("pointercancel", done);
        row.classList.remove("dragging");
        const ids = [...list.children].map((r) => r.dataset.id);
        await Promise.all(ids.map((id, i) => sb.from("buddy_reads").update({ rank: i + 1 }).eq("id", id)));
        renderBuddy();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", done);
      grip.addEventListener("pointercancel", done);
    });
  }
}

// ---------- BookClub: Gemeinsame Klassiker ----------

// [Schlüssel, Titel, Autor:in, Deckelfarbe]. Neue Titel einfach hier anhängen (keine Migration nötig).
// Der Schlüssel wird in der Datenbank gespeichert und darf sich nicht mehr ändern.
const CLASSICS = [
  ["faust", "Faust", "Goethe", "#7a1f2b", "faust.jpg"],
  ["moby-dick", "Moby Dick", "Melville", "#2b3a41", "moby-dick.jpg"],
  ["anna-karenina", "Anna Karenina", "Tolstoi", "#72071a", "anna-karenina.jpg"],
  ["kleiner-prinz", "Der kleine Prinz", "Saint-Exupéry", "#edad2d", "kleiner-prinz.jpg"],
  ["1984", "1984", "George Orwell", "#a79528", "1984.jpg"],
  ["stolz-und-vorurteil", "Stolz und Vorurteil", "Jane Austen", "#a47e05", "stolz-und-vorurteil.jpg"],
  ["krieg-und-frieden", "Krieg und Frieden", "Tolstoi", "#363d3d", "krieg-und-frieden.jpg"],
  ["hamlet", "Hamlet", "Shakespeare", "#1e2a4a", "hamlet.jpg"],
  ["great-gatsby", "The Great Gatsby", "F. Scott Fitzgerald", "#7a5c0e", "great-gatsby.jpg"],
  ["don-quijote", "Don Quijote", "Cervantes", "#f37b5b", "don-quijote.jpg"],
  ["jane-eyre", "Jane Eyre", "Charlotte Brontë", "#4d2811", "jane-eyre.jpg"],
  ["wuthering-heights", "Wuthering Heights", "Emily Brontë", "#5d6568", "wuthering-heights.jpg"],
  ["sommernachtstraum", "Ein Sommernachtstraum", "Shakespeare", "#4b2e83", "sommernachtstraum.jpg"],
  ["huckleberry-finn", "Die Abenteuer des Huckleberry Finn", "Mark Twain", "#101240", "huckleberry-finn.jpg"],
  ["odyssee", "Die Odyssee", "Homer", "#184947", "odyssee.jpg"],
  ["little-women", "Little Women", "Louisa May Alcott", "#653830", "little-women.jpg"],
  ["sense-and-sensibility", "Verstand und Gefühl", "Jane Austen", "#a49eb3", "sense-and-sensibility.jpg"],
  ["dorian-gray", "Das Bildnis des Dorian Gray", "Oscar Wilde", "#323232", "dorian-gray.jpg"],
  ["schatzinsel", "Die Schatzinsel", "Robert Louis Stevenson", "#663d1d", "schatzinsel.jpg"],
  ["oliver-twist", "Oliver Twist", "Charles Dickens", "#b0a99e", "oliver-twist.jpg"],
  ["alice", "Alice im Wunderland", "Lewis Carroll", "#e3c4d2", "alice.jpg"],
  ["gullivers-reisen", "Gullivers Reisen", "Jonathan Swift", "#6ba0b5", "gullivers-reisen.jpg"],
  ["monte-cristo", "Der Graf von Monte Christo", "Alexandre Dumas", "#52635e", "monte-cristo.jpg"],
  ["farm-der-tiere", "Farm der Tiere", "George Orwell", "#520404", "farm-der-tiere.jpg"],
  ["robinson-crusoe", "Robinson Crusoe", "Daniel Defoe", "#465359", "robinson-crusoe.jpg"],
  ["in-80-tagen", "In 80 Tagen um die Welt", "Jules Verne", "#2cbacc", "in-80-tagen.jpg"],
  ["jekyll-hyde", "Der seltsame Fall des Dr. Jekyll und Mr. Hyde", "Robert Louis Stevenson", "#96af58", "jekyll-hyde.jpg"],
  ["phantom-der-oper", "Das Phantom der Oper", "Gaston Leroux", "#4b1213", "phantom-der-oper.jpg"],
];

async function loadClassics() {
  const { data, error } = await sb.from("classic_reads").select("user_id, classic_id");
  if (error) {
    $("classics-status").textContent =
      "Die Klassiker konnten nicht geladen werden. Wurde Migration 013 im Supabase SQL Editor ausgeführt? (" + error.message + ")";
    return;
  }
  $("classics-status").textContent = "";
  classicReads = data;
}

// Namen derer, die das Buch gelesen haben (ich zuerst)
function classicReaders(id) {
  const names = [];
  if (classicReads.some((r) => r.classic_id === id && r.user_id === me.id)) names.push(me.display_name);
  if (friend && classicReads.some((r) => r.classic_id === id && r.user_id === friend.id)) names.push(friend.display_name);
  return names;
}

function classicCard([id, title, author, color, image]) {
  const readers = classicReaders(id);
  const mine = classicReads.some((r) => r.classic_id === id && r.user_id === me.id);
  const done = readers.length > 0;

  const cover = el("div", { className: "classic-cover" + (done ? " done" : "") });
  cover.style.setProperty("--cover", color);
  if (image) {
    // Buchdeckel als Bild (schwarz-weiß, bis ein Buch gelesen ist)
    cover.classList.add("has-img");
    const img = el("img", { src: `assets/classics/${image}?v=1`, alt: "", loading: "lazy" });
    img.onerror = () => {
      cover.classList.remove("has-img");
      img.remove();
      cover.prepend(el("div", { className: "classic-cover-title" }, title));
    };
    cover.append(img);
  } else {
    cover.append(el("div", { className: "classic-cover-title" }, title));
  }
  if (done) {
    const check = el("span", { className: "classic-check" }, "✓");
    check.setAttribute("aria-hidden", "true");
    cover.append(check);
  }

  const card = el("button", { className: "classic", type: "button" });
  card.setAttribute("aria-pressed", String(mine));
  card.setAttribute(
    "aria-label",
    `${title}: ` + (done ? `gelesen von ${readers.join(" und ")}` : "noch offen") + (mine ? ", Markierung zurücknehmen" : ", als gelesen markieren")
  );
  card.append(
    cover,
    el("div", { className: "classic-title" }, title),
    el("div", { className: "classic-author" }, author),
    el("div", { className: "classic-readers" }, done ? "von " + readers.join(" & ") : "")
  );
  card.onclick = () => toggleClassic(id);
  return card;
}

function renderClassics() {
  if (!me) return;
  // Erklärung verschwindet, sobald das Prinzip einmal benutzt wurde
  let understood = classicReads.some((r) => r.user_id === me.id);
  try {
    understood = understood || localStorage.getItem("coread-classics-hint-done") === "1";
  } catch (e) {}
  $("classics-hint").hidden = understood;
  $("classics-grid").replaceChildren(...CLASSICS.map(classicCard));
}

async function toggleClassic(id) {
  const has = classicReads.some((r) => r.classic_id === id && r.user_id === me.id);
  const { error } = has
    ? await sb.from("classic_reads").delete().eq("user_id", me.id).eq("classic_id", id)
    : await sb.from("classic_reads").insert({ classic_id: id });
  if (error) {
    $("classics-status").textContent = "Das hat nicht geklappt: " + error.message;
    return;
  }
  $("classics-status").textContent = "";
  try {
    localStorage.setItem("coread-classics-hint-done", "1");
  } catch (e) {}
  classicReads = has
    ? classicReads.filter((r) => !(r.classic_id === id && r.user_id === me.id))
    : [...classicReads, { user_id: me.id, classic_id: id }];
  renderClassics();
}


// ---------- Login ----------

function authMessage(text) {
  $("auth-status").textContent = text;
}

$("auth-form").onsubmit = async (event) => {
  event.preventDefault();
  authMessage("Anmeldung läuft …");
  const { error } = await sb.auth.signInWithPassword({
    email: $("auth-email").value.trim(),
    password: $("auth-password").value,
  });
  if (error) authMessage("Anmeldung fehlgeschlagen: " + error.message);
};

$("btn-signup").onclick = async () => {
  const email = $("auth-email").value.trim();
  const password = $("auth-password").value;
  if (!email || password.length < 8) {
    authMessage("Bitte E-Mail und ein Passwort mit mindestens 8 Zeichen eingeben.");
    return;
  }
  authMessage("Registrierung läuft …");
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: { data: { display_name: $("auth-name").value.trim() } },
  });
  if (error) {
    authMessage("Registrierung fehlgeschlagen: " + error.message);
  } else if (!data.session) {
    authMessage("Fast geschafft: Bitte bestätige deine E-Mail-Adresse über den Link in der Mail.");
  }
};

$("logout").onclick = () => sb.auth.signOut();

async function onSession(session) {
  const loggedIn = !!session;
  $("view-auth").hidden = loggedIn;
  $("nav").hidden = !loggedIn;
  $("logout").hidden = !loggedIn;

  if (!loggedIn) {
    me = null;
    friend = null;
    myLibrary = [];
    myKids = [];
    classicReads = [];
    $("bell").hidden = true;
    $("tab-profile").hidden = true;
    $("open-settings").hidden = true;
    for (const id of ["view-home", "view-library", "view-journal", "view-feed", "view-kids", "view-profile", "view-series", "view-want", "view-friend", "view-buddyhub"]) $(id).hidden = true;
    return;
  }

  try {
    const { data, error } = await sb.from("profiles").select("*").eq("id", session.user.id).single();
    if (error) throw error;
    me = data;
    applyKidsSetting();
    await loadFriend();
    // Reiter der Freundin: Zaza sieht "Lindi", alle anderen sehen "Zaza"
    const friendName = /zaza/i.test(me.display_name || "") ? "Lindi" : "Zaza";
    friendNick = friendName;
    $("tab-profile").hidden = false;
    $("open-settings").hidden = false;
    await reloadMyLibrary();
    await loadGoals();
    renderFriendPanel();
    refreshBell();
    syncBuddy();
    showTab(resumeView());
    scheduleImageOptimization();
    setTimeout(maybeStartScreens, 900);
  } catch (err) {
    $("view-auth").hidden = false;
    authMessage("Konnte deine Daten nicht laden: " + err.message);
  }
}

// ---------- Bedienung ----------

// ---------- Glöckchen: neue Beiträge der Freundin ----------

// Update-Hinweis: Die App vergleicht ihre eigene Version (aus index.html) mit version.json auf dem Server
const APP_V = Number(((document.querySelector('script[src^="app.js"]') || { getAttribute: () => "" }).getAttribute("src").match(/v=(\d+)/) || [])[1]) || 0;
let updateInfo = null;

async function checkUpdate() {
  try {
    const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) return;
    const v = await res.json();
    const newer = APP_V && Number(v.build) > APP_V;
    updateInfo = newer && v.notes ? v : null; // nur mit Text erscheint der Hinweis im Glöckchen
    latestBuild = newer ? Number(v.build) : 0;
    if (newer) autoReloadIfIdle();
  } catch (e) {}
}

// Neue Version erkannt: die App lädt sich selbst neu (mit geänderter Adresse, das umgeht den Zwischenspeicher),
// aber nur, wenn gerade nichts offen oder angefangen ist. Pro Version höchstens ein Versuch, damit nie eine Schleife entsteht.
let latestBuild = 0;
function autoReloadIfIdle() {
  if (!latestBuild) return;
  try {
    // Pro Version höchstens 3 Versuche, mit mindestens 60 s Abstand (verhindert eine Schleife, erlaubt aber einen erneuten Versuch)
    const st = JSON.parse(sessionStorage.getItem("coread-auto-reload") || "{}");
    const tries = st.build === latestBuild ? st.tries || 0 : 0;
    if (tries >= 3 || (st.build === latestBuild && Date.now() - (st.at || 0) < 60000)) return;
    const busy =
      document.querySelector("dialog[open]") ||
      (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) ||
      [...document.querySelectorAll("textarea")].some((t) => t.value.trim());
    if (busy) {
      showUpdateToast();
      return;
    }
    sessionStorage.setItem("coread-auto-reload", JSON.stringify({ build: latestBuild, tries: tries + 1, at: Date.now() }));
  } catch (e) {
    return;
  }
  reloadApp();
}
// Kleiner Hinweis, wenn die neue Version gerade nicht automatisch geladen werden kann (z. B. Fenster offen)
function showUpdateToast() {
  if ($("update-toast")) return;
  const t = el("button", { id: "update-toast", className: "update-toast", type: "button", onclick: () => reloadApp() }, "Neue Version verfügbar – tippen zum Laden");
  document.body.appendChild(t);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && me) checkUpdate(); });
// Unabhängig vom Glöckchen alle 40 Sekunden prüfen (und beim Zurückholen der App), damit neue Versionen sicher ankommen
setInterval(() => { if (me && !document.hidden) checkUpdate(); }, 40000);
window.addEventListener("pageshow", () => { if (me) checkUpdate(); });

// Einstellungen: laufende Version und manuelle Suche nach einer neuen
function initVersionInfo() {
  const line = $("app-version"), btn = $("app-update"), msg = $("app-update-msg");
  if (!line || !btn) return;
  line.textContent = "Version " + (APP_V || "?");
  btn.onclick = async () => {
    msg.textContent = "Suche …";
    try {
      const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
      const v = await res.json();
      if (APP_V && Number(v.build) > APP_V) {
        msg.textContent = `Neue Version ${v.build} gefunden, lade neu …`;
        setTimeout(reloadApp, 400);
      } else msg.textContent = "Du hast die neueste Version.";
    } catch (e) {
      msg.textContent = "Konnte nicht prüfen. Bist du online?";
    }
  };
}
initVersionInfo();

// Meldungen aus dem Repo (news.json): "for" = "all" oder ein Teil des Namens (z. B. "zaza"); gelesen wird pro Gerät gemerkt
let repoNews = [];
const NEWS_SEEN_KEY = "coread-news-seen";
const DAY_MS = 864e5;
const BELL_VIEW_KEY = "coread-bell-view";

async function checkNews() {
  try {
    const res = await fetch("news.json?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) return;
    const list = await res.json();
    repoNews = Array.isArray(list) ? list : [];
  } catch (e) {}
}

function newsSeen() {
  try {
    return new Set(JSON.parse(localStorage.getItem(NEWS_SEEN_KEY) || "[]"));
  } catch (e) {
    return new Set();
  }
}

// Ältere Hinweise gelten nie als neu, auch wenn dieses Gerät noch nichts als gesehen gespeichert hat
const isRecentNews = (n) => { const t = Date.parse(n.at); return !t || Date.now() - t < 14 * DAY_MS; };
function unreadRepoNews() {
  if (!me) return [];
  const seen = newsSeen();
  const name = String(me.display_name || "").toLowerCase();
  return repoNews
    .filter((n) => n && n.id && n.text && !seen.has(n.id) && isRecentNews(n) && (!n.for || n.for === "all" || name.includes(String(n.for).toLowerCase())))
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

// Meldungen bleiben im Glöckchen, bis sie zweimal gelesen (Glöckchen geöffnet) wurden; pro Gerät gemerkt
const BELL_READS_KEY = "coread-bell-reads";
function bellReads() {
  try { return JSON.parse(localStorage.getItem(BELL_READS_KEY) || "{}") || {}; } catch (e) { return {}; }
}
function bellRead(key) { return bellReads()[key] || 0; }
function bumpBellReads(keys) {
  try {
    const r = bellReads();
    for (const k of keys) r[k] = (r[k] || 0) + 1;
    // Aufräumen: nur die letzten 300 Einträge behalten
    const ks = Object.keys(r);
    if (ks.length > 300) for (const k of ks.slice(0, ks.length - 300)) delete r[k];
    localStorage.setItem(BELL_READS_KEY, JSON.stringify(r));
  } catch (e) {}
}
function visibleRepoNews() {
  if (!me) return [];
  const name = String(me.display_name || "").toLowerCase();
  return repoNews
    .filter((n) => n && n.id && n.text && (!n.for || n.for === "all" || name.includes(String(n.for).toLowerCase())))
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

function markRepoNewsSeen(list) {
  try {
    const seen = newsSeen();
    for (const n of list) seen.add(n.id);
    localStorage.setItem(NEWS_SEEN_KEY, JSON.stringify([...seen]));
  } catch (e) {}
}

function reloadApp() {
  location.replace(location.pathname + "?neu=" + Date.now());
}

function setBell(count) {
  if (updateInfo) count += 1;
  count += unreadRepoNews().length;
  const badge = $("bell-badge");
  badge.hidden = count < 1;
  badge.textContent = count > 9 ? "9+" : String(count);
  $("bell").setAttribute("aria-label", count ? `${count} Neuigkeiten` : "Neuigkeiten");
}

let bellPosts = 0;
let bellPostRows = [];
let bellEvents = 0;

async function countEvents(table, extra, since) {
  let q = sb.from(table).select("user_id", { count: "exact", head: true }).eq("user_id", friend.id).gt("created_at", since || me.events_seen_at);
  if (extra) q = q.eq("kind", extra);
  const { count, error } = await q;
  return error ? 0 : count || 0;
}

// Neue Reihen der anderen Person (ab Migration 055: Zeitpunkt, wann eine Reihe angelegt wurde)
async function friendNewSeries() {
  if (!friend) return [];
  const { data, error } = await sb.from("library_entries").select("series, series_set_at").eq("user_id", friend.id).not("series", "is", null);
  if (error || !data) return [];
  const first = new Map();
  for (const r of data) {
    const t = r.series_set_at ? Date.parse(r.series_set_at) : 0;
    if (!first.has(r.series) || t < first.get(r.series)) first.set(r.series, t);
  }
  return [...first].filter(([, t]) => t > Date.now() - 30 * DAY_MS).map(([name, t]) => ({ name, at: t }));
}

async function refreshBell() {
  const bell = $("bell");
  // ohne Migration 009 (Spalte fehlt) bleibt das Glöckchen unsichtbar
  if (!me || !me.feed_seen_at) {
    bell.hidden = true;
    return;
  }
  bell.hidden = false;
  await Promise.all([checkUpdate(), checkNews()]);
  // Neue Beiträge der anderen Person seit dem letzten Besuch der Pinnwand (einzeln, mit Titel)
  try {
    const { data: np, error: npErr } = await sb
      .from("posts")
      .select("id, title, created_at, auto, books(title)")
      .neq("user_id", me.id)
      .gt("created_at", me.feed_seen_at)
      .order("created_at", { ascending: false })
      .limit(20);
    if (npErr) throw npErr;
    bellPostRows = np || [];
    // Rote Zahl: alle noch ungelesenen Beiträge
    bellPosts = bellPostRows.length;
  } catch (e) {
    console.warn("Pinnwand-Meldungen konnten nicht geladen werden", e);
  }
  // Alles andere zählt, solange es seit dem letzten Öffnen des Glöckchens neu ist
  bellEvents = 0;
  if (friend && me.events_seen_at) {
    const cut = me.events_seen_at;
    bellEvents = (await countEvents("profile_books", "favorite", cut)) + (await countEvents("profile_books", "recommendation", cut));
    const [prop, com, ser] = await Promise.all([
      sb.from("buddy_reads").select("id", { count: "exact", head: true }).eq("proposed_by", friend.id).eq("status", "proposed").gt("created_at", cut),
      sb.from("post_comments").select("id", { count: "exact", head: true }).neq("user_id", me.id).gt("created_at", cut),
      friendNewSeries(),
    ]);
    if (!prop.error) bellEvents += prop.count || 0;
    const bs = await sb.from("buddy_reads").select("id", { count: "exact", head: true }).eq("status", "active").neq("started_by", me.id).gt("started_at", cut);
    if (!bs.error) bellEvents += bs.count || 0;
    if (!com.error) bellEvents += com.count || 0;
    bellEvents += ser.filter((x) => x.at > Date.parse(cut)).length;
    const { count: newsCount, error: newsError } = await sb.from("app_news").select("id", { count: "exact", head: true }).gt("created_at", cut);
    if (!newsError) bellEvents += newsCount || 0;
  }
  setBell(bellPosts + bellEvents);
}

// Pinnwand wurde angesehen: alles bis zum neuesten Beitrag gilt als gelesen
async function markFeedSeen(newestIso) {
  if (!me || !me.feed_seen_at || !newestIso || newestIso <= me.feed_seen_at) return;
  me.feed_seen_at = newestIso;
  bellPosts = 0;
  bellPostRows = [];
  setBell(bellEvents);
  await sb.from("profiles").update({ feed_seen_at: newestIso }).eq("id", me.id);
}

// Neuigkeiten-Liste: neueste oben. Erscheint 24 Stunden lang nichts Neues, wird die Liste leer.
$("bell").onclick = async () => {
  const nick = friendNick || "Deine Freundin";
  const now = Date.now();
  const ts = (x) => { const t = Date.parse(x); return isNaN(t) ? 0 : t; };
  const since3 = new Date(now - 30 * DAY_MS).toISOString();
  const items = [];
  const seenNews = newsSeen();
  const repoUnread = unreadRepoNews();
  for (const n of visibleRepoNews().filter(isRecentNews)) items.push({ text: n.text, at: ts(n.at), fresh: !seenNews.has(n.id) && isRecentNews(n) });
  let newest = 0;
  const evItem = (it) => { items.push(it); if (it.at > newest) newest = it.at; };
  const feedSeen = me.feed_seen_at ? ts(me.feed_seen_at) : 0;
  const evSeen = me.events_seen_at ? ts(me.events_seen_at) : 0;
  const [pr, cr, series] = await Promise.all([
    sb.from("posts").select("id, created_at").neq("user_id", me.id).gt("created_at", since3).order("created_at", { ascending: false }).limit(20),
    sb.from("post_comments").select("id, created_at").neq("user_id", me.id).gt("created_at", since3).order("created_at", { ascending: false }).limit(20),
    friendNewSeries(),
  ]);
  for (const r of pr.data || []) items.push({ text: `Neuer Beitrag von ${nick} auf der Pinnwand`, at: ts(r.created_at), go: "feed", fresh: ts(r.created_at) > feedSeen });
  for (const r of cr.data || []) evItem({ text: `${nick} hat auf der Pinnwand kommentiert`, at: ts(r.created_at), go: "feed", fresh: ts(r.created_at) > evSeen });
  for (const x of series) evItem({ text: `${nick} hat eine neue Reihe hinzugefügt: ${x.name}`, at: x.at, go: "series", fresh: x.at > evSeen });
  if (me.events_seen_at) {
    const [news, fav, rec, prop] = await Promise.all([
      sb.from("app_news").select("created_at, text").gt("created_at", since3).order("created_at", { ascending: false }).limit(20),
      friend ? sb.from("profile_books").select("created_at, books(title)").eq("user_id", friend.id).eq("kind", "favorite").gt("created_at", since3).order("created_at", { ascending: false }).limit(8) : { data: [] },
      friend ? sb.from("profile_books").select("created_at, books(title)").eq("user_id", friend.id).eq("kind", "recommendation").gt("created_at", since3).order("created_at", { ascending: false }).limit(8) : { data: [] },
      friend ? sb.from("buddy_reads").select("created_at").eq("proposed_by", friend.id).eq("status", "proposed").gt("created_at", since3).order("created_at", { ascending: false }).limit(8) : { data: [] },
    ]);
    for (const n of news.data || []) evItem({ text: n.text, at: ts(n.created_at), fresh: ts(n.created_at) > evSeen });
    for (const r of rec.data || []) evItem({ text: `${nick} hat dir eine Buchempfehlung eingetragen: ${r.books ? r.books.title : ""}`, at: ts(r.created_at), go: "friend", fresh: ts(r.created_at) > evSeen });
    for (const r of fav.data || []) evItem({ text: `${nick} hat ein neues Lieblingsbuch markiert: ${r.books ? r.books.title : ""}`, at: ts(r.created_at), go: "friend", fresh: ts(r.created_at) > evSeen });
    for (const r of prop.data || []) evItem({ text: `${nick} hat einen neuen Buddy-Read vorgeschlagen`, at: ts(r.created_at), go: "buddy", fresh: ts(r.created_at) > evSeen });
    const started = await sb.from("buddy_reads").select("started_at, books(title)").eq("status", "active").neq("started_by", me.id).gt("started_at", since3).order("started_at", { ascending: false }).limit(5);
    for (const r of started.data || []) evItem({ text: `Buddy Read gestartet: ${r.books ? r.books.title : ""}`, at: ts(r.started_at), go: "buddy", fresh: ts(r.started_at) > evSeen });
  }
  items.sort((a, b) => b.at - a.at);
  // Ungelesenes bleibt stehen, bis es gesehen wurde. Erst danach zählt die 24-Stunden-Regel:
  // 24 Stunden nach dem letzten Öffnen mit Neuem wird die Liste leer.
  let lastView = 0;
  try { lastView = Number(localStorage.getItem(BELL_VIEW_KEY)) || 0; } catch (e) {}
  const hasFresh = items.some((x) => x.fresh);
  // Gesehenes bleibt nur 24 Stunden nach seinem eigenen Zeitpunkt stehen, Älteres verschwindet
  const list = items.filter((x) => x.fresh || now - x.at <= DAY_MS).slice(0, 25);
  if (hasFresh) { try { localStorage.setItem(BELL_VIEW_KEY, String(now)); } catch (e) {} }
  const rows = [];
  if (updateInfo) rows.push({ text: "Update verfügbar: " + (updateInfo.notes || "Neue Version der App.") + " Tippe hier zum Neuladen.", action: reloadApp, fresh: true });
  rows.push(...list);
  const mkRow = (r) => {
    const b = el("button", { className: "bell-row" + (r.fresh ? " fresh" : ""), type: "button" }, r.text);
    b.onclick = () => {
      if (r.action) return r.action();
      $("bell-dialog").close();
      if (r.go) showTab(r.go);
    };
    return b;
  };
  $("bell-list").replaceChildren(...(rows.length ? rows.map(mkRow) : [el("p", { className: "meta" }, "Aktuell keine Neuigkeiten.")]));
  $("bell-dialog").showModal();
  markRepoNewsSeen(repoUnread);
  // Beiträge in der Liste gelten damit als gesehen: die rote Zahl verschwindet
  const newestPost = Math.max(0, ...(pr.data || []).map((r) => ts(r.created_at)));
  if (newestPost > feedSeen) await markFeedSeen(new Date(newestPost).toISOString());
  let saveErr = null;
  // Gelesen-Zeitpunkt: mindestens jetzt, damit nichts als neu übrig bleibt, was die Liste nicht zeigt
  if (items.some((x) => x.fresh) || (newest && newest > evSeen)) {
    const iso = new Date(Math.max(now, newest)).toISOString();
    me.events_seen_at = iso;
    bellEvents = 0;
    const { error: seenErr } = await sb.from("profiles").update({ events_seen_at: iso }).eq("id", me.id);
    if (seenErr) saveErr = seenErr.message;
  }
  // Kleine Fußzeile: App-Stand und Fehler beim Speichern von „gelesen“
  const script = document.querySelector('script[src*="app.js"]');
  const build = script && /v=(\d+)/.exec(script.getAttribute("src") || "");
  $("bell-list").append(el("p", { className: "meta bell-foot" }, `App-Stand ${build ? build[1] : "?"}${saveErr ? " · Speichern fehlgeschlagen: " + saveErr : ""}`));
  bellPosts = 0;
  setBell(bellPosts + bellEvents);
};
$("bell-close").onclick = () => $("bell-dialog").close();
setInterval(refreshBell, 60000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshBell();
});

// Letzte Ansicht merken: nach höchstens einer Stunde Pause öffnet die App dort wieder
const RESUME_MS = 60 * 60 * 1000;
const RESUMABLE = ["home", "library", "journal", "feed", "kids", "profile", "settings", "buddy", "buddyhub", "series", "friend"];
function rememberView(name) {
  try {
    if (name) localStorage.setItem("coread-view", name);
    localStorage.setItem("coread-view-ts", String(Date.now()));
  } catch (e) {}
}
function resumeView() {
  try {
    const v = localStorage.getItem("coread-view");
    const ts = Number(localStorage.getItem("coread-view-ts"));
    if (v && RESUMABLE.includes(v) && ts && Date.now() - ts < RESUME_MS) return v;
  } catch (e) {}
  return "home";
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) rememberView();
  else if (me && Date.now() - (Number(localStorage.getItem("coread-view-ts")) || Date.now()) >= RESUME_MS) showTab("home");
});
window.addEventListener("pagehide", () => rememberView());

// Chip oben rechts: zwischen meiner und der Startseite der anderen Person wechseln
function paintWhoChips(name) {
  const mine = name === "home";
  const other = friendNick || "Partnerin";
  const own = friendNick === "Lindi" ? "Zaza" : "Lindi";
  document.querySelectorAll(".who-chip").forEach((chip) => {
    const a = el("button", { className: "who-opt" + (mine ? " on" : ""), type: "button" }, own);
    const b = el("button", { className: "who-opt" + (mine ? "" : " on"), type: "button" }, other);
    a.setAttribute("aria-pressed", String(mine));
    b.setAttribute("aria-pressed", String(!mine));
    a.onclick = () => { if (!mine) showTab("home"); };
    b.onclick = () => { if (mine) showTab("friend"); };
    chip.replaceChildren(a, b);
  });
}

function showTab(name) {
  if (name === "kids" && !kidsEnabled()) name = "home";
  if (name === "bookclub") name = "home"; // BookClub-Reiter ist weg: der offene CoRead steht auf der Startseite
  rememberView(name);
  if (name !== "library" && libSelectMode) setSelectMode(false);
  const navName = name === "settings" ? "profile" : name === "series" ? (seriesFriendView ? "home" : "home") : name === "buddy" ? "buddyhub" : name === "want" || name === "quotes" ? "home" : name === "friend" ? "home" : name;
  for (const n of ["home", "library", "journal", "feed", "kids", "profile", "settings", "buddy", "buddyhub", "series", "want", "friend", "quotes"]) {
    $("view-" + n).hidden = n !== name;
    const t = $("tab-" + n);
    if (t && n !== "settings" && n !== "buddy" && n !== "series" && n !== "want" && n !== "friend" && n !== "quotes") t.classList.toggle("active", n === navName);
  }
  paintWhoChips(name);
  window.scrollTo(0, 0);
  if (name === "library") renderLibrary();
  if (name === "journal") {
    journalFriendLib = null; // Zazas Einträge beim Öffnen neu laden
    renderYearOverview();
  }
  if (name === "home") {
    renderHome();
  }
  if (name === "kids") renderKids();
  if (name === "profile") renderProfile();
  if (name === "settings") renderSettings();
  if (name === "buddy") renderBuddyThread();
  if (name === "buddyhub") renderBuddy();
  if (name === "series") renderSeriesPage();
  if (name === "want") renderWantPage();
  if (name === "quotes") renderQuotes(true);
  if (name === "friend") renderFriendShelves();
  if (name === "feed") {
    feedLimit = FEED_PAGE;
    loadFeed();
  }
}

$("tab-home").onclick = () => showTab("home");
$("logo-home").onclick = () => {
  if (me) showTab("home");
};
$("logo-home").onkeydown = (e) => {
  if ((e.key === "Enter" || e.key === " ") && me) {
    e.preventDefault();
    showTab("home");
  }
};
$("tab-kids").onclick = () => showTab("kids");
function applyKidsSetting() {
  const on = kidsEnabled();
  $("tab-kids").hidden = !on;
  $("kids-toggle").checked = on;
  if (!on && !$("view-kids").hidden) showTab("home");
}
// Einstellungen: fehlende Seitenzahlen für alle eigenen Bücher nachschlagen und in der Datenbank eintragen
// Bücher, für die keine Seitenzahl gesucht wird: nur über die Reihe angelegte (ohne Status, nicht im Regal) und Reiseführer
const needsPages = (b) => {
  const e = b.entry || {};
  if (!e.status && !e.owned) return false;
  if ((e.genres || b.genres || []).some((g) => /reiseführer/i.test(g))) return false;
  return true;
};

// Liste aller Bücher ohne Seitenzahl (antippen öffnet das Buch zum Eintragen)
function renderPagesMissing() {
  const box = $("pages-missing");
  if (!box) return;
  const list = myLibrary.filter((b) => !b.pages && !(b.entry && b.entry.pagesTotal) && needsPages(b));
  if (!list.length) { box.replaceChildren(el("p", { className: "meta" }, "Alle Bücher haben eine Seitenzahl.")); return; }
  const rows = list.map((b) => {
    const r = el("button", { className: "stats-missing-row", type: "button" }, `${b.title}${(b.authors || [])[0] ? " – " + b.authors[0] : ""}`);
    r.onclick = () => showDetail(b);
    return r;
  });
  const lst = el("div", { className: "stats-missing-list", hidden: true }, ...rows);
  const btn = el("button", { className: "stats-missing-btn", type: "button" }, `${list.length} ${list.length === 1 ? "Buch" : "Bücher"} ohne Seitenzahl ▾`);
  btn.onclick = () => { lst.hidden = !lst.hidden; btn.textContent = btn.textContent.replace(/[▾▴]$/, lst.hidden ? "▾" : "▴"); };
  box.replaceChildren(btn, lst);
}

$("pages-fill").onclick = async () => {
  const btn = $("pages-fill"), status = $("pages-fill-status");
  const todo = myLibrary.filter((b) => !b.pages && (b.isbn || b.title) && needsPages(b));
  if (!todo.length) { status.textContent = "Alle Bücher haben schon eine Seitenzahl."; renderPagesMissing(); return; }
  btn.disabled = true;
  let done = 0, found = 0, failed = 0, next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const b = todo[next++];
      const n = await lookupPages(b);
      if (n) {
        const { error } = await sb.from("library_entries").update({ pages_total: n }).eq("user_id", me.id).eq("book_id", b.id);
        if (error) failed++; else found++;
      }
      done++;
      status.textContent = `Suche läuft … ${done} von ${todo.length}`;
    }
  };
  try { await Promise.all([worker(), worker(), worker()]); } catch (err) { status.textContent = err.message; }
  try { await reloadMyLibrary(); } catch (err) {}
  btn.disabled = false;
  renderPagesMissing();
  status.textContent = `Fertig: ${found} von ${todo.length} Büchern haben jetzt eine Seitenzahl.${failed ? ` ${failed} konnten nicht gespeichert werden.` : ""}${todo.length - found - failed ? ` ${todo.length - found - failed} wurden nirgends gefunden (Seitenzahl von Hand eintragen).` : ""}${noIsbn ? ` ${noIsbn} Bücher haben keine ISBN.` : ""}`;
};

$("kids-toggle").onchange = async () => {
  const on = $("kids-toggle").checked;
  if (me) {
    me.show_thea = on;
    const { error } = await sb.from("profiles").update({ show_thea: on }).eq("id", me.id);
    if (error) delete me.show_thea; // Migration fehlt noch: auf diesem Gerät merken
  }
  try {
    localStorage.setItem("coread-kids-off", $("kids-toggle").checked ? "0" : "1");
  } catch (e) {}
  applyKidsSetting();
};
applyKidsSetting();

// Thea's Library: Theas Bücherregal (Kinderbücher zum Vorlesen)
let kidsView = "mine"; // "mine" oder "friend"
let friendKids = [];
let kidsQuery = "";
let kidsLang = "";
let kidsSort = "added";
async function renderKids() {
  const box = $("kids-content");
  // Zaza führt Theas Bücherregal; Lindi sieht hier Zazas Bücher (nur ansehen)
  let list = myKids;
  const readOnly = !isOwnerOfThea() && !!friend;
  if (readOnly) {
    box.replaceChildren(el("p", { className: "meta" }, "Lädt…"));
    try {
      friendKids = await fetchLibrary(friend.id, "only");
    } catch (err) {
      friendKids = [];
    }
    list = friendKids;
  }
  const search = el("input", { className: "lib-search", type: "search", placeholder: "Kinderbücher durchsuchen", autocomplete: "off", value: kidsQuery });
  const select = el("select");
  select.setAttribute("aria-label", "Sprache");
  for (const [val, text] of [["", "Alle Sprachen"], ["en", "Englisch"], ["de", "Deutsch"]]) select.append(el("option", { value: val, selected: kidsLang === val }, text));
  const bar = el("div", { className: "lib-toolbar" }, search);
  if (!readOnly) {
    const plus = el("button", { className: "btn add-btn", type: "button" }, "+");
    plus.setAttribute("aria-label", "Buch zu Theas Bücherregal hinzufügen");
    plus.title = "Buch hinzufügen";
    plus.onclick = () => {
      sheetFrom = "thea";
      $("add-sheet").showModal();
    };
    bar.append(plus);
  }
  const langRow = el("label", { className: "sort-row" }, "Sprache:", select);
  const sortSel = el("select");
  sortSel.setAttribute("aria-label", "Sortieren");
  for (const [val, text] of [["added", "Zuletzt hinzugefügt"], ["title", "Titel (A–Z)"], ["author", "Autor:in (A–Z)"], ["rating", "Bewertung (beste zuerst)"]]) sortSel.append(el("option", { value: val, selected: kidsSort === val }, text));
  const sortRow = el("label", { className: "sort-row" }, "Sortieren:", sortSel);
  sortSel.onchange = () => {
    kidsSort = sortSel.value;
    draw();
  };
  const count = el("p", { className: "meta" });
  const grid = el("div", { className: "grid" });
  const draw = () => {
    const words = normalize(kidsQuery).split(/\s+/).filter(Boolean);
    const shown = sortBooks(list, kidsSort)
      .filter((b) => !kidsLang || bookLang(b) === kidsLang)
      .filter((b) => {
        if (!words.length) return true;
        const hay = normalize([b.title, b.subtitle, b.authors.join(" "), b.publisher, b.isbn].join(" "));
        return words.every((w) => hay.includes(w));
      });
    count.textContent = shown.length ? `${shown.length} ${shown.length === 1 ? "Buch" : "Bücher"}` : "";
    if (!shown.length) {
      grid.replaceChildren(
        el("p", { className: "meta" }, !list.length ? readOnly ? `${friendNick} hat noch keine Bücher in Theas Bücherregal.` : "Noch keine Bücher in Theas Bücherregal. Tippe auf + oder setze in einem Buch den Haken „Theas Bücherregal hinzufügen“." : "Keine Treffer.")
      );
      return;
    }
    grid.replaceChildren(...shown.map((b) => bookCard(b, readOnly, "kids")));
  };
  search.oninput = () => {
    kidsQuery = search.value;
    draw();
  };
  select.onchange = () => {
    kidsLang = select.value;
    draw();
  };
  box.replaceChildren(...(readOnly ? [el("p", { className: "meta" }, `Theas Bücherregal von ${friendNick}`)] : []), bar, sortRow, langRow, count, grid);
  draw();
}
$("tab-profile").onclick = () => showTab("profile");


// ---------- Profil: Lieblingsbücher, Buchempfehlung, Ausgeliehen ----------

const SHELVES = {
  favorite: { add: "Lieblingsbuch hinzufügen", notePlaceholder: "Was liebst du an diesem Buch? (optional)", noteLabel: "Deine Notiz", empty: "Noch kein Lieblingsbuch. Mit + fügst du eins hinzu." },
  recommendation: { add: "Buchempfehlung hinzufügen", notePlaceholder: "Warum sollte sie es lesen? (optional)", noteLabel: "Deine Empfehlung", empty: "Noch keine Empfehlung. Mit + fügst du eine hinzu." },
  borrowed: { add: "Ausgeliehenes Buch hinzufügen", notePlaceholder: "z. B. an Zaza, bis Weihnachten", noteLabel: "An wen oder von wem ausgeliehen?", empty: "Nichts ausgeliehen. Mit + merkst du dir ein Buch." },
};

let profileBooks = []; // eigene
let friendProfileBooks = []; // von der anderen Person (ohne "Ausgeliehen")
let addKind = null; // gesetzt, wenn die Buchsuche für das Profil geöffnet wurde

async function fetchProfileBooks(userId) {
  const { data, error } = await sb
    .from("profile_books")
    .select("id, kind, note, created_at, borrowed_at, books(*)")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  // Hat die Person in ihrer Bibliothek ein eigenes Cover gesetzt, gilt dieses auch hier
  let covers = {};
  try {
    const { data: lib } = await sb.from("library_entries").select("book_id, custom_cover").eq("user_id", userId).not("custom_cover", "is", null);
    for (const l of lib || []) covers[l.book_id] = l.custom_cover;
  } catch (e) {}
  return data.map((r) => {
    const book = dbToBook(r.books);
    return { ...book, cover: covers[book.id] || book.cover, pbId: r.id, kind: r.kind, note: r.note || "", borrowedAt: r.borrowed_at || null };
  });
}

// "seit 3 Wochen" für ausgeliehene Bücher
function sinceText(iso) {
  if (!iso) return "";
  const days = Math.floor((new Date(todayLocal() + "T00:00:00") - new Date(iso + "T00:00:00")) / 86400000);
  if (days < 0) return "";
  if (days === 0) return "seit heute";
  if (days === 1) return "seit gestern";
  if (days < 14) return `seit ${days} Tagen`;
  if (days < 60) return `seit ${Math.floor(days / 7)} Wochen`;
  if (days < 730) return `seit ${Math.floor(days / 30)} Monaten`;
  return `seit ${Math.floor(days / 365)} Jahren`;
}

function slideCard(item, readOnly) {
  const card = el("button", { className: "pslide", type: "button" });
  card.append(coverElement(item), el("div", { className: "title" }, item.title), el("div", { className: "author" }, item.authors.join(", ")));
  if (item.kind === "borrowed" && item.borrowedAt) card.append(el("div", { className: "pslide-since" }, sinceText(item.borrowedAt)));
  if (item.note) card.append(el("div", { className: "pslide-note" }, item.note));
  card.onclick = () => openProfileBook(item, readOnly);
  return card;
}

function renderShelf(container, items, kind, readOnly, emptyText) {
  const list = items.filter((i) => i.kind === kind);
  if (!list.length) {
    container.replaceChildren(el("p", { className: "meta shelf-empty" }, emptyText));
    return;
  }
  container.replaceChildren(...list.map((i) => slideCard(i, readOnly)));
}

// ---------- Vorlieben (Lieblingsautoren, Interessen & Genres) ----------

const PREF_GENRES = ["Fantasy", "Romantasy", "Krimi", "Thriller", "Liebesroman", "Historischer Roman", "Science-Fiction", "Klassiker", "Young Adult", "Sachbuch", "Biografie", "Humor", "Horror", "Dystopie", "Dark Romance", "Mythologie", "Psychothriller", "Abenteuer"];

const prefKey = (s) => s.trim().toLocaleLowerCase("de");

async function savePrefs(authors, interests) {
  const status = $("pref-status");
  const { error } = await sb.from("profiles").update({ favorite_authors: authors, interests }).eq("id", me.id);
  if (error) {
    status.textContent = "Konnte nicht gespeichert werden: " + error.message;
    return false;
  }
  me.favorite_authors = authors;
  me.interests = interests;
  status.textContent = "";
  renderPrefs();
  return true;
}

function prefChip(text, onRemove) {
  const chip = el("span", { className: "chip" }, text);
  if (onRemove) {
    const x = el("button", { className: "chip-x", type: "button" }, "×");
    x.setAttribute("aria-label", text + " entfernen");
    x.onclick = onRemove;
    chip.append(x);
  }
  return chip;
}

function renderPrefs() {
  const authors = me.favorite_authors || [];
  const interests = me.interests || [];
  $("pref-authors").replaceChildren(...authors.map((n) => prefChip(n, () => savePrefs(authors.filter((x) => x !== n), interests))));
  const have = new Set(interests.map(prefKey));
  $("pref-genres").replaceChildren(
    ...PREF_GENRES.map((g) => {
      const on = have.has(prefKey(g));
      const b = el("button", { className: "chip toggle" + (on ? " on" : ""), type: "button" }, g);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.onclick = () => savePrefs(authors, on ? interests.filter((x) => prefKey(x) !== prefKey(g)) : [...interests, g]);
      return b;
    })
  );
  const presets = new Set(PREF_GENRES.map(prefKey));
  $("pref-custom").replaceChildren(
    ...interests.filter((x) => !presets.has(prefKey(x))).map((n) => prefChip(n, () => savePrefs(authors, interests.filter((x) => x !== n))))
  );
}

function addPref(inputId, field) {
  const input = $(inputId);
  const value = input.value.trim().replace(/\s+/g, " ");
  if (!value) return;
  const authors = me.favorite_authors || [];
  const interests = me.interests || [];
  const list = field === "authors" ? authors : interests;
  if (list.some((x) => prefKey(x) === prefKey(value))) {
    input.value = "";
    return;
  }
  const limit = field === "authors" ? 40 : 60;
  if (list.length >= limit) {
    $("pref-status").textContent = "Das sind schon genug Einträge.";
    return;
  }
  input.value = "";
  savePrefs(field === "authors" ? [...authors, value] : authors, field === "authors" ? interests : [...interests, value]);
}
// Autorensuche: gleicht die Eingabe mit Open Library und deinen Büchern ab, damit Namen richtig geschrieben sind
const normName = (s) => s.toLocaleLowerCase("de").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
function editRatio(x, y) {
  if (!x.length && !y.length) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}
function nameScore(query, name) {
  const q = normName(query), n = normName(name);
  if (!q || !n) return 0;
  if (n === q) return 1;
  const full = editRatio(q, n);
  const qt = q.split(" "), nt = n.split(" ");
  const tok = qt.reduce((s, t) => s + Math.max(...nt.map((u) => (u.startsWith(t) && t.length >= 2 ? 0.95 : editRatio(t, u)))), 0) / qt.length;
  return Math.max(full, tok * 0.97);
}
let authorSuggestions = [];
let authorSeq = 0;
let authorTimer = null;
function localAuthors() {
  const set = new Set();
  for (const b of [...myLibrary, ...(buddy.friendLib || [])]) for (const n of b.authors || []) set.add(n);
  return [...set];
}
function renderAuthorSuggest(query, remoteDone) {
  const box = $("pref-author-suggest");
  const have = new Set((me.favorite_authors || []).map(prefKey));
  const q = query.trim();
  if (q.length < 2) {
    box.hidden = true;
    authorSuggestions = [];
    return;
  }
  const rows = authorSuggestions.filter((s) => !have.has(prefKey(s.name))).slice(0, 6);
  box.replaceChildren(
    ...rows.map((s) => {
      const b = el("button", { className: "suggest-item", type: "button" }, s.name, s.top ? el("span", { className: "meta" }, " · " + s.top) : "");
      b.onclick = () => chooseAuthor(s.name);
      return b;
    })
  );
  if (!rows.length) {
    if (remoteDone) {
      const keep = el("button", { className: "suggest-item", type: "button" }, `Nichts gefunden. „${q}“ trotzdem übernehmen`);
      keep.onclick = () => chooseAuthor(q);
      box.replaceChildren(keep);
    } else {
      box.replaceChildren(el("div", { className: "meta" }, "Suche …"));
    }
  }
  box.hidden = false;
}
function chooseAuthor(name) {
  $("pref-author-input").value = "";
  $("pref-author-suggest").hidden = true;
  authorSuggestions = [];
  const authors = me.favorite_authors || [];
  if (authors.some((x) => prefKey(x) === prefKey(name))) return;
  if (authors.length >= 40) {
    $("pref-status").textContent = "Das sind schon genug Einträge.";
    return;
  }
  savePrefs([...authors, name], me.interests || []);
}
async function searchAuthors(query) {
  const seq = ++authorSeq;
  const q = query.trim();
  const words = q.split(/\s+/).filter(Boolean);
  const found = new Map();
  const add = (name, top) => {
    if (!name) return;
    const s = nameScore(q, name);
    if (s < 0.6) return;
    const k = prefKey(name);
    if (!found.has(k) || found.get(k).score < s) found.set(k, { name, top, score: s });
  };
  for (const n of localAuthors()) add(n, "");
  const publish = (done) => {
    if (seq !== authorSeq) return;
    authorSuggestions = [...found.values()].sort((x, y) => y.score - x.score);
    renderAuthorSuggest(q, done);
  };
  publish(false);
  const queries = [q, words.map((w) => w + "~").join(" "), words[words.length - 1] + "*"];
  try {
    const results = await Promise.all(
      queries.map((term) =>
        fetch(`https://openlibrary.org/search/authors.json?limit=12&q=${encodeURIComponent(term)}`)
          .then((r) => (r.ok ? r.json() : { docs: [] }))
          .catch(() => ({ docs: [] }))
      )
    );
    for (const res of results) for (const d of res.docs || []) add(d.name, d.top_work || "");
  } catch (e) {}
  publish(true);
}
$("pref-author-input").oninput = () => {
  clearTimeout(authorTimer);
  const v = $("pref-author-input").value;
  if (v.trim().length < 2) {
    authorSeq++;
    renderAuthorSuggest(v, false);
    return;
  }
  authorTimer = setTimeout(() => searchAuthors(v), 300);
};
$("pref-author-form").onsubmit = (e) => {
  e.preventDefault();
  const v = $("pref-author-input").value.trim();
  if (!v) return;
  const best = authorSuggestions.find((s) => !(me.favorite_authors || []).some((x) => prefKey(x) === prefKey(s.name)));
  if (best && best.score >= 0.75) chooseAuthor(best.name);
  else searchAuthors(v);
};
$("pref-interest-form").onsubmit = (e) => {
  e.preventDefault();
  addPref("pref-interest-input", "interests");
};

// ---------- Buchempfehlungen "Für dich" (Startseite) ----------

const RECS_KEY = "coread-recs-v3";
const RECS_DISMISS_KEY = "coread-recs-dismissed";
const RECS_MAX_AGE = 12 * 60 * 60 * 1000;
const GENRE_SUBJECT = {
  Fantasy: "fantasy", Romantasy: "fantasy romance", Krimi: "mystery", Thriller: "thriller", Liebesroman: "romance",
  "Historischer Roman": "historical fiction", "Science-Fiction": "science fiction", Klassiker: "classics", "Young Adult": "young adult fiction",
  Sachbuch: "nonfiction", Biografie: "biography", Humor: "humor", Horror: "horror", Dystopie: "dystopian",
  "Dark Romance": "dark romance", Mythologie: "mythology", Psychothriller: "psychological thriller", Abenteuer: "adventure",
};
const RECS_JUNK = /zusammenfassung|analyse|lektürehilfe|study guide|summary|erläuterungen|arbeitsheft|sammelband|\b(box|bundle)\b|gesamtausgabe|trivia|workbook/i;
let recsBusy = false;

const recBookKey = (b) => normName(b.title) + "|" + normName((b.authors || [])[0] || "");
const shuffled = (list) => [...list].sort(() => Math.random() - 0.5);
function readJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch (e) {
    return fallback;
  }
}
let recFeedback = []; // Rückmeldungen aus der Datenbank
let recFeedbackLoaded = false;
async function loadRecFeedback() {
  const { data, error } = await sb.from("rec_feedback").select("book_key, authors, block_author, category, source, created_at").eq("user_id", me.id);
  if (!error) {
    recFeedback = data || [];
    recFeedbackLoaded = true;
  }
}
const recDismissed = () => new Set([...readJson(RECS_DISMISS_KEY, []), ...recFeedback.map((f) => f.book_key)]);
const recBlockedAuthors = () => new Set(recFeedback.filter((f) => f.block_author).flatMap((f) => (f.authors || []).map(normName)));
const authorBlocked = (b, blocked) => (b.authors || []).some((x) => blocked.has(normName(x)));

const RECS_REASONS = ["Habe ich schon gelesen", "Falsche Sprache", "Sachbuch oder Fachbuch", "Falsches Genre", "Autor:in gefällt mir nicht", "Interessiert mich nicht"];
// Schnell ausblenden: zählt als "Interessiert mich nicht"; Rückgängig oder Grund angeben im Hinweis darunter
let recToastTimer = 0;
async function quickDismissRec(item) {
  const b = item.book;
  const key = recBookKey(b);
  const row = { book_key: key, title: b.title, authors: b.authors || [], source: item.src || null, category: "Interessiert mich nicht", note: null, block_author: false };
  const { error } = await sb.from("rec_feedback").insert(row);
  if (error) { alert("Konnte nicht ausgeblendet werden: " + error.message); return; }
  recFeedback.push({ ...row, created_at: new Date().toISOString() });
  renderRecs();
  document.querySelectorAll(".rec-toast").forEach((t) => t.remove());
  clearTimeout(recToastTimer);
  const undo = el("button", { className: "link-btn", type: "button" }, "Rückgängig");
  const why = el("button", { className: "link-btn", type: "button" }, "Grund angeben");
  const remove = async () => {
    await sb.from("rec_feedback").delete().eq("user_id", me.id).eq("book_key", key);
    recFeedback = recFeedback.filter((f) => f.book_key !== key);
  };
  const toast = el("div", { className: "rec-toast", role: "status" }, el("span", {}, "Ausgeblendet."), undo, why);
  const close = () => toast.remove();
  undo.onclick = async () => { close(); await remove(); renderRecs(); };
  why.onclick = async () => { close(); await remove(); renderRecs(); openRecFeedback(item); };
  document.body.append(toast);
  recToastTimer = setTimeout(close, 7000);
}

function openRecFeedback(item) {
  const b = item.book;
  let reason = null;
  const msg = el("p", { className: "meta", role: "status" });
  const chips = el("div", { className: "chips" });
  const blockBox = el("input", { type: "checkbox" });
  const blockRow = el("span", {});
  blockRow.hidden = true;
  const note = el("textarea", { rows: 3, maxLength: 500, placeholder: "Weil … (optional)" });
  note.setAttribute("aria-label", "Anmerkung");
  const send = el("button", { className: "btn", type: "button" }, "Senden");
  const draw = () => {
    chips.replaceChildren(
      ...RECS_REASONS.map((r) => {
        const c = el("button", { className: "chip toggle" + (reason === r ? " on" : ""), type: "button" }, r);
        c.setAttribute("aria-pressed", reason === r ? "true" : "false");
        c.onclick = () => {
          reason = r;
          msg.textContent = "";
          draw();
        };
        return c;
      })
    );
  };
  draw();
  // Ähnliche Bücher aus meinem Regal (für "Habe ich schon gelesen": evtl. steht es dort unter anderem Namen)
  const similarOwned = () => {
    const ct = coreTitle(b.title);
    const words = new Set(ct.split(" ").filter((w) => w.length > 2));
    const score = (m) => {
      const t = [m.title, m.originalTitle].filter(Boolean).map(coreTitle);
      const ratio = Math.max(...t.map((x) => editRatio(x, ct)));
      const mw = new Set(t.join(" ").split(" ").filter((w) => w.length > 2));
      const inter = [...words].filter((w) => mw.has(w)).length;
      const jac = words.size && mw.size ? inter / Math.min(words.size, mw.size) : 0;
      return Math.max(ratio, jac * 0.9);
    };
    return myLibrary
      .map((m) => ({ m, s: score(m), same: (m.authors || []).some((x) => (b.authors || []).some((y) => sameAuthor(x, y))) }))
      .filter((x) => (x.same ? x.s >= 0.3 : x.s >= 0.7))
      .sort((x, y) => y.s - x.s)
      .slice(0, 4);
  };
  const store = async (extra) => {
    const userNote = note.value.trim();
    const row = {
      book_key: recBookKey(b),
      title: b.title,
      authors: b.authors || [],
      source: item.src || null,
      category: reason,
      note: [userNote, extra].filter(Boolean).join(" | ").slice(0, 500) || null,
      block_author: reason === "Autor:in gefällt mir nicht",
    };
    const { error } = await sb.from("rec_feedback").insert(row);
    if (error) {
      msg.textContent = "Konnte nicht gespeichert werden: " + error.message;
      return false;
    }
    recFeedback.push({ ...row, created_at: new Date().toISOString() });
    return true;
  };
  send.onclick = async () => {
    if (!reason) {
      if (!note.value.trim()) {
        msg.textContent = "Bitte wähle zuerst oben einen Grund aus.";
        return;
      }
      reason = "Anderes"; // nur Text eingegeben: als "Anderes" speichern
    }
    send.disabled = true;
    if (reason === "Habe ich schon gelesen") {
      const cands = similarOwned();
      if (cands.length) {
        // Zweiter Schritt: steht es evtl. schon im Regal?
        const rows = cands.map(({ m }) => {
          const r = el("button", { className: "suggest-item", type: "button" }, m.title, el("span", { className: "meta" }, ` · ${(m.authors || []).join(", ")}`));
          r.onclick = async () => {
            if (!(await store(`Steht schon im Regal als: ${m.title}`))) return;
            $("rec-dialog").close();
            renderRecs();
            showDetail(m);
          };
          return r;
        });
        const fresh = el("button", { className: "btn", type: "button" }, "Nein, noch nicht in meiner Bibliothek");
        fresh.onclick = async () => {
          fresh.disabled = true;
          if (!(await store(""))) {
            fresh.disabled = false;
            return;
          }
          $("rec-dialog").close();
          renderRecs();
          showDetail(b, false, { status: "read" });
        };
        $("rec-content").replaceChildren(
          el("p", { className: "meta" }, `${b.title} · ${(b.authors || []).join(", ")}`),
          el("div", { className: "pref-label" }, "Steht das Buch schon in deinem Regal?"),
          el("div", { className: "suggest" }, ...rows),
          el("div", { className: "actions" }, fresh),
          msg
        );
        return;
      }
    }
    if (!(await store(""))) {
      send.disabled = false;
      return;
    }
    $("rec-dialog").close();
    renderRecs();
    if (reason === "Habe ich schon gelesen") showDetail(b, false, { status: "read" });
  };
  const cancel = el("button", { className: "btn secondary", type: "button" }, "Abbrechen");
  cancel.onclick = () => $("rec-dialog").close();
  $("rec-content").replaceChildren(
    el("p", { className: "meta" }, `${b.title} · ${(b.authors || []).join(", ")}`),
    el("div", { className: "pref-label" }, "Was passt nicht?"),
    chips,
    blockRow,
    note,
    el("div", { className: "actions" }, send, cancel),
    msg
  );
  $("rec-dialog").showModal();
}
$("rec-close").onclick = () => $("rec-dialog").close();

// Titel auf den Kern reduzieren: "Origin - Text" und "Origin" sind dasselbe Buch
function coreTitle(t) {
  let s = String(t || "").toLocaleLowerCase("de").replace(/[(\[].*?[)\]]/g, " ");
  s = s.split(/\s[-–—]\s|:/)[0];
  s = normName(s).replace(/\b(roman|band|bd|teil|buch|ausgabe)\s*\d*\b/g, " ").replace(/\s\d+$/, "").replace(/\s+/g, " ").trim();
  return s;
}
const surname = (n) => normName(n).split(" ").pop();
const sameAuthor = (x, y) => nameScore(x, y) >= 0.8 || (surname(x).length >= 3 && surname(x) === surname(y));
function sameBook(a, b) {
  const aa = a.authors || [], ab = b.authors || [];
  if (aa.length && ab.length && !aa.some((x) => ab.some((y) => sameAuthor(x, y)))) return false;
  const ca = coreTitle(a.title), cb = coreTitle(b.title);
  if (!ca || !cb) return false;
  if (ca === cb || editRatio(ca, cb) >= 0.88) return true;
  const [short, long] = ca.length <= cb.length ? [ca, cb] : [cb, ca];
  return short.length >= 4 && long.startsWith(short + " ") && long.split(" ").length - short.split(" ").length <= 2;
}
function ownedBooks() {
  const list = [];
  for (const b of myLibrary) {
    list.push({ id: b.id, title: b.title, authors: b.authors });
    if (b.originalTitle && b.originalTitle !== b.title) list.push({ id: b.id, title: b.originalTitle, authors: b.authors });
  }
  return list;
}
const isOwned = (book, own) => own.some((o) => o.id === book.id || sameBook(o, book));

// Nur deutschsprachige Bücher
function germanOk(b) {
  const l = String(b.language || "").toLowerCase();
  return l === "ger" || l.startsWith("de");
}
// Keine Dissertationen, Lektürehilfen oder wissenschaftlichen Arbeiten
const SCI_TITLE = /dissertation|doctoral|thesis|habilitation|masterarbeit|bachelorarbeit|diplomarbeit|magisterarbeit|hausarbeit|seminararbeit|facharbeit|wissenschaftlich|\bstudie\b|untersuchung|tagungsband|proceedings|festschrift|interpretation|textanalyse|abitur|klausur|referat|handbuch|beiträge zur|zur frage|empirische/i;
const SCI_PUBLISHER = /universit|hochschule|akademikerverlag|grin\b|diplomica|vdm\b|lap lambert|springer|de gruyter|tectum|waxmann|kovač|peter lang|nomos|duncker|mohr siebeck|wissenschaftlich|academic|press\b/i;
const SCI_CATEGORY = /literary criticism|study aids|education|dissertation|thesis|academic|reference|language arts|social science|philosophy|psychology|political science|law\b|medical|computers|technology & engineering|business & economics/i;
function scienceLike(b) {
  const text = `${b.title || ""} ${b.subtitle || ""}`;
  if (SCI_TITLE.test(text)) return true;
  if (SCI_PUBLISHER.test(b.publisher || "")) return true;
  if ((b.categories || []).some((c) => SCI_CATEGORY.test(String(c)))) return true;
  if (b.pages && b.pages < 60) return true;
  return false;
}

async function authorBooksForRecs(name) {
  let res = [];
  try {
    res = await searchGoogle(`inauthor:"${name}"`, "de");
  } catch (e) {
    try {
      res = await searchOpenLibrary(`author:"${name}"`, "");
    } catch (e2) {
      res = [];
    }
  }
  return res.filter((b) => (b.authors || []).some((a) => nameScore(name, a) >= 0.8));
}
async function subjectBooksForRecs(term, start = 0) {
  const q = GENRE_SUBJECT[term] ? `subject:${GENRE_SUBJECT[term]}` : term;
  try {
    return await searchGoogle(q, "de", start);
  } catch (e) {
    try {
      return await searchOpenLibrary(GENRE_SUBJECT[term] || term, "");
    } catch (e2) {
      return [];
    }
  }
}

// Aus dem Feedback lernen: Genres pausieren, Sprache und Sachbücher strenger prüfen
const REC_PAUSE_MS = 45 * 86400000;
function recPenalties() {
  const now = Date.now();
  const genreHits = new Map();
  let strictLang = 0, strictNonfic = 0;
  for (const f of recFeedback) {
    const age = f.created_at ? now - new Date(f.created_at).getTime() : 0;
    if (age > REC_PAUSE_MS) continue;
    const src = String(f.source || "");
    const m = src.match(/^(?:discover|genre):(.+)$/);
    if (m && (f.category === "Falsches Genre" || f.category === "Interessiert mich nicht")) genreHits.set(m[1], (genreHits.get(m[1]) || 0) + (f.category === "Falsches Genre" ? 2 : 1));
    if (f.category === "Falsche Sprache") strictLang++;
    if (f.category === "Sachbuch oder Fachbuch" || f.category === "Kein passendes Buch (z. B. wissenschaftlich)") strictNonfic++;
  }
  const pausedGenres = new Set([...genreHits.entries()].filter(([, n]) => n >= 2).map(([g]) => g));
  return { pausedGenres, strictLang: strictLang >= 1, strictNonfic: strictNonfic >= 1 };
}
const NONFICTION_CAT = /nonfiction|non-fiction|sachbuch|biograph|ratgeber|self-help|science|wissenschaft|history|geschichte|cooking|travel|reference|business|health|psychology/i;

async function buildRecs() {
  const pen = recPenalties();
  const own = ownedBooks();
  const dismissed = recDismissed();
  const blocked = recBlockedAuthors();
  const chosen = [];
  const ok = (b, src) => {
    if (!b || !b.cover || !b.title || RECS_JUNK.test(b.title)) return false;
    if (src !== "friend" && (!germanOk(b) || scienceLike(b))) return false;
    if (src === "friend" && pen.strictLang && !germanOk(b)) return false;
    if (pen.strictNonfic && (b.categories || []).some((c) => NONFICTION_CAT.test(String(c)))) return false;
    if (isOwned(b, own) || dismissed.has(recBookKey(b)) || authorBlocked(b, blocked)) return false;
    return !chosen.some((c) => sameBook(c, b));
  };
  const take = (list, n, reason, src) => {
    const out = [];
    for (const b of list) {
      if (out.length >= n) break;
      if (!ok(b, src)) continue;
      chosen.push(b);
      out.push({ book: b, reason, src });
    }
    return out;
  };

  // 1. Bücher, die der Freundin gefallen haben
  const groups = { friend: [], rated: [], fav: [], genre: [], discover: [] };
  if (friend) {
    let flib = [];
    try {
      flib = await fetchLibrary(friend.id);
    } catch (e) {}
    const likedAll = flib.filter((b) => b.entry.status === "read" && (b.entry.rating || 0) >= 4);
    const liked = [...shuffled(likedAll.filter((b) => b.entry.rating >= 4.5)), ...shuffled(likedAll.filter((b) => b.entry.rating < 4.5))]; // gleiche Gewichtung, aber jedes Mal andere Reihenfolge
    for (const b of liked) {
      const book = { ...b, id: b.id };
      delete book.entry;
      groups.friend.push(...take([book], 1, `Gefällt ${friendNick} (${starText(b.entry.rating)}) und könnte dir auch gefallen!`, "friend"));
      if (groups.friend.length >= 4) break;
    }
  }

  // 2. Weitere Bücher der Autoren, die ich hoch bewertet habe, 3. Lieblingsautoren, 4. Interessen
  const usedAuthors = new Set();
  const seeds = [];
  const readBooks = myLibrary.filter((b) => b.entry.status === "read" && (b.authors || []).length);
  const pool = [...shuffled(readBooks.filter((b) => b.entry.rating >= 4.5)), ...shuffled(readBooks.filter((b) => b.entry.rating >= 4 && b.entry.rating < 4.5)), ...shuffled(readBooks.filter((b) => !b.entry.rating))];
  for (const b of pool) {
    const a = b.authors[0];
    if (usedAuthors.has(prefKey(a))) continue;
    usedAuthors.add(prefKey(a));
    const why = b.entry.rating >= 4.5 ? `Weil du „${b.title}“ mit 5 Sternen bewertet hast.` : b.entry.rating >= 4 ? `Weil dir „${b.title}“ gefallen hat (4 Sterne).` : `Weil du „${b.title}“ gelesen hast.`;
    seeds.push({ kind: "rated", author: a, reason: "Kennst du schon? " + why });
    if (seeds.length >= 3) break;
  }
  for (const name of shuffled(me.favorite_authors || [])) {
    if (usedAuthors.has(prefKey(name))) continue;
    usedAuthors.add(prefKey(name));
    seeds.push({ kind: "fav", author: name, reason: `Kennst du schon? ${name} gehört zu deinen Lieblingsautoren.` });
    if (seeds.filter((s) => s.kind === "fav").length >= 3) break;
  }
  const topics = shuffled((me.interests || []).filter((t) => !pen.pausedGenres.has(t))).slice(0, 3);

  const results = await Promise.all([
    ...seeds.map((s) => authorBooksForRecs(s.author).then((list) => ({ s, list }))),
    ...topics.map((t) => subjectBooksForRecs(t).then((list) => ({ t, list }))),
  ]);
  for (const r of results) {
    if (r.s) groups[r.s.kind].push(...take(r.list, 2, r.s.reason, r.s.kind));
    else groups.genre.push(...take(shuffled(r.list).slice(0, 12), 2, `Passt zu deinem Interesse „${r.t}“.`, "genre:" + r.t));
  }

  // 5. Neue Autor:innen in den Genres, die ich oft lese oder hoch bewertet habe (nur Autor:innen, die ich noch nicht kenne)
  try {
    const knownAuthors = new Set([...myLibrary, ...myKids].flatMap((b) => (b.authors || []).map(prefKey)));
    for (const n of me.favorite_authors || []) knownAuthors.add(prefKey(n));
    const score = new Map();
    for (const b of myLibrary) {
      const gs = (b.entry && b.entry.genres) || [];
      const w = 1 + (b.entry.rating >= 4.5 ? 2 : b.entry.rating >= 4 ? 1 : 0);
      for (const g of gs) {
        if (/sachbuch|reiseführer|ratgeber|koch|kinder/i.test(g)) continue;
        const o = score.get(g) || { n: 0, top: 0 };
        o.n += 1;
        o.top += w - 1;
        score.set(g, o);
      }
    }
    const ranked = [...score.entries()].filter(([g]) => !pen.pausedGenres.has(g)).sort((a, b) => b[1].n + b[1].top * 2 - (a[1].n + a[1].top * 2)).slice(0, 6);
    const picks = shuffled(ranked).slice(0, 3);
    const found = await Promise.all(picks.map(([g]) => subjectBooksForRecs(g, Math.floor(Math.random() * 4) * 20).then((list) => ({ g, list }))));
    for (const [i, r] of found.entries()) {
      const info = picks[i][1];
      const why = info.top >= info.n ? `Weil du „${r.g}“ top bewertet hast.` : `Weil du „${r.g}“ gerne liest.`;
      const fresh = shuffled(r.list).filter((b) => (b.authors || []).length && !(b.authors || []).some((a) => knownAuthors.has(prefKey(a))));
      const got = take(fresh, 3, why, "discover:" + r.g);
      groups.discover.push(...got);
      got.forEach((g2) => (g2.book.authors || []).forEach((a) => knownAuthors.add(prefKey(a)))); // pro Autor:in nur ein Buch
    }
  } catch (e) {}

  // abwechselnd mischen
  const order = shuffled(["friend", "rated", "fav", "genre", "discover"]);
  const out = [];
  for (let i = 0; out.length < 16 && i < 16; i++) for (const g of order) if (groups[g][i] && out.length < 16) out.push(groups[g][i]);
  return out;
}

function recsSignature() {
  return JSON.stringify([me.favorite_authors || [], me.interests || [], friend ? friend.id : null]);
}

async function refreshRecs(force) {
  if (!me || recsBusy) return;
  if (!recFeedbackLoaded) {
    await loadRecFeedback();
    renderRecs();
  }
  const cache = readJson(RECS_KEY, null);
  if (!force && cache && cache.sig === recsSignature() && Date.now() - cache.ts < RECS_MAX_AGE) return;
  recsBusy = true;
  try {
    const items = await buildRecs();
    try {
      localStorage.setItem(RECS_KEY, JSON.stringify({ ts: Date.now(), sig: recsSignature(), items }));
    } catch (e) {}
    renderRecs();
  } catch (e) {
    // Empfehlungen sind optional: bei Fehlern bleibt der Bereich einfach leer
  } finally {
    recsBusy = false;
  }
}

const recSessionSeed = Math.floor(Date.now() / RECS_MAX_AGE) % 2147483647; // wechselt nur alle 12 Stunden
function renderRecs() {
  const box = $("home-recs");
  if (!box) return;
  const cache = readJson(RECS_KEY, null);
  const own = ownedBooks();
  const dismissed = recDismissed();
  const blocked = recBlockedAuthors();
  const items = ((cache && cache.items) || []).filter((it) => !isOwned(it.book, own) && !dismissed.has(recBookKey(it.book)) && !authorBlocked(it.book, blocked));
  if (!items.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  // Alle 12 Stunden andere Auswahl und Reihenfolge aus dem Vorrat (dazwischen stabil)
  const hash = (str) => { let h = recSessionSeed; for (let i = 0; i < str.length; i++) h = (Math.imul(h, 31) + str.charCodeAt(i)) | 0; return h; };
  const shown = [...items].sort((x, y) => hash(recBookKey(x.book)) - hash(recBookKey(y.book))).slice(0, 10);
  const cards = shown.map((it) => {
    const b = it.book;
    const card = el("div", { className: "rec" });
    const cover = el("button", { className: "rec-cover", type: "button" }, coverElement(b));
    cover.setAttribute("aria-label", b.title + " ansehen");
    cover.onclick = () => showDetail(b, false, { status: "want" }, false, true);
    const add = el("button", { className: "btn small", type: "button" }, "+ Merken");
    add.onclick = async () => {
      add.disabled = true;
      try {
        await saveEntry(b, { status: "want", owned: false, audiobook: false, startedAt: null, finishedAt: null, progress: null, rating: null, customCover: null });
        await reloadMyLibrary();
        renderHome();
      } catch (err) {
        add.disabled = false;
        add.textContent = "Fehler, nochmal";
      }
    };
    // ✕: ein Tipp blendet das Buch aus (mit Rückgängig); gedrückt halten öffnet die Gründe
    const x = el("button", { className: "rec-x", type: "button", title: "Nicht interessiert, ausblenden" }, "✕");
    x.setAttribute("aria-label", `${b.title} ausblenden`);
    let pressTimer = 0, longPress = false;
    x.addEventListener("pointerdown", () => {
      longPress = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => { longPress = true; if (navigator.vibrate) navigator.vibrate(10); openRecFeedback(it); }, 500);
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) x.addEventListener(ev, () => clearTimeout(pressTimer));
    x.onclick = () => { if (!longPress) quickDismissRec(it); };
    card.append(x);
    card.append(
      cover,
      el(
        "div",
        { className: "rec-body" },
        el("div", { className: "title" }, b.title),
        el("div", { className: "author" }, (b.authors || []).join(", ")),
        el("div", { className: "rec-reason" }, it.reason),
        el("div", { className: "rec-actions" }, add)
      )
    );
    return card;
  });
  box.replaceChildren(el("h3", {}, "Das könnte dir auch gefallen:"), el("div", { className: "recs-row" }, ...cards));
}

async function renderProfile() {
  renderPrefs();
  const nick = friendNick || "deine Freundin";
  $("rec-title").textContent = friend ? `Buchempfehlung für ${nick}` : "Buchempfehlung";
  try {
    profileBooks = await fetchProfileBooks(me.id);
  } catch (err) {
    profileBooks = [];
    for (const k of Object.keys(SHELVES)) $("shelf-" + k).replaceChildren(el("p", { className: "meta" }, "Konnte nicht geladen werden: " + err.message));
    return;
  }
  for (const k of Object.keys(SHELVES)) renderShelf($("shelf-" + k), profileBooks, k, false, SHELVES[k].empty);
}

// Karte "liest gerade" für die Freundin: wie auf der Startseite, nur zum Ansehen
function friendHeroCard(book, nick) {
  const info = progressInfo(book);
  const compact = true; // beim anderen immer die kompakte Karte
  const fill = el("div", { className: "bar-fill" });
  fill.style.width = info.pct + "%";
  const bar = el("div", { className: "bar" }, fill);
  const labelRow = el("div", { className: "hero-top" }, el("div", { className: "hero-label" }, `${nick} liest gerade`));
  const cover = el("div", { className: "hero-cover tappable" }, coverElement(book));
  cover.setAttribute("role", "button");
  cover.setAttribute("aria-label", `Details zu ${book.title}`);
  cover.onclick = () => showDetail(book, true);
  const authors = el("div", { className: "author" }, book.authors.join(", "));
  const title = compact ? el("div", { className: "hero-title-btn" }, book.title) : el("h2", {}, book.title);
  const body = el("div", { className: "hero-info" }, labelRow, title, authors, bar, el("div", { className: "progress-text" }, info.text));
  return el("div", { className: "hero compact hero-friend" }, cover, body);
}

async function renderFriendShelves() {
  const box = $("friend-shelves");
  if (!friend) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const nick = friendNick || friend.display_name;
  $("friend-fav-title").textContent = `${nick}s Lieblingsbücher`;

  let lib = [];
  let fGoals = [];
  try {
    lib = await fetchLibrary(friend.id);
  } catch (err) {}
  try {
    const { data } = await sb.from("reading_goals").select("period_start, period_end, target").eq("user_id", friend.id).order("created_at", { ascending: false });
    fGoals = data || [];
  } catch (err) {}

  // Liest gerade (neueste zuerst, wie auf der Startseite)
  const reading = lib
    .filter((b) => b.entry.status === "reading")
    .map((b, i) => ({ b, i, k: b.entry.startedAt || "9999-12-31" }))
    .sort((x, y) => (x.k < y.k ? 1 : x.k > y.k ? -1 : x.i - y.i))
    .map((x) => x.b);
  renderFriendTracker(lib);
  const hero = $("friend-hero");
  if (!reading.length) {
    hero.replaceChildren(
      el(
        "div",
        { className: "hero compact hero-none hero-friend" },
        el("div", { className: "hero-cover" }, el("div", { className: "hero-none-ph" }, "📖")),
        el("div", { className: "hero-info" }, el("div", { className: "hero-label" }, `${nick} liest gerade`), el("div", { className: "hero-none-title" }, "Gerade kein Buch"), el("p", { className: "meta hero-none-sub" }, `Sobald ${nick} ein Buch anfängt, siehst du es hier.`))
      )
    );
  } else {
    const track = el("div", { className: "carousel" }, ...reading.map((b) => el("div", { className: "slide" }, friendHeroCard(b, nick))));
    const dots = reading.map((b, i) => {
      const dot = el("button", { className: i === 0 ? "dot active" : "dot", type: "button", "aria-label": `Buch ${i + 1}: ${b.title}` });
      dot.onclick = () => track.scrollTo({ left: i * track.clientWidth, behavior: "smooth" });
      return dot;
    });
    track.onscroll = () => {
      const i = Math.round(track.scrollLeft / track.clientWidth);
      dots.forEach((dot, j) => dot.classList.toggle("active", j === i));
    };
    hero.replaceChildren(track, ...(reading.length > 1 ? [el("div", { className: "dots" }, ...dots)] : []));
  }

  // Seiten-Statistik der Freundin (ohne Kinderbücher, wie bei der eigenen)
  friendStats.lib = lib.filter((b) => !isKidBook(b));
  renderPagesChart($("friend-stats"), friendStats.lib, friendStats);

  // Kacheln
  $("friend-shelf-count").textContent = lib.filter((b) => b.entry.owned).length;
  $("friend-stack-count").textContent = lib.filter(isUnread).length;
  const today = todayLocal();
  const goal = fGoals.find((g) => g.period_start <= today && today <= g.period_end);
  const readIn = (from, to) => lib.filter((b) => b.entry.status === "read" && b.entry.finishedAt && b.entry.finishedAt >= from && b.entry.finishedAt <= to);
  if (goal) {
    $("friend-year-label").textContent = goalLabel(goal);
    $("friend-year-count").textContent = `${readIn(goal.period_start, goal.period_end).length}/${goal.target}`;
  } else {
    const year = String(new Date().getFullYear());
    $("friend-year-label").textContent = `Gelesen ${year}`;
    $("friend-year-count").textContent = readIn(`${year}-01-01`, `${year}-12-31`).length;
  }

  // Möchte-ich-lesen-Liste der Freundin
  const theirWant = lib.filter(wantTest());
  // Gleiche Kopfzeile wie auf der eigenen Startseite: Titel, Anzahl und ›, antippen öffnet die ganze Liste
  const openFriendAll = el("button", { className: "want-open", type: "button" }, el("h3", {}, "Merkliste"), el("span", { className: "meta" }, `${theirWant.length} ${theirWant.length === 1 ? "Buch" : "Bücher"} ›`));
  wantFriendBooks = theirWant;
  openFriendAll.onclick = () => {
    wantFriendView = true;
    wantQuery = "";
    showTab("want");
  };
  $("friend-want-title").replaceChildren(openFriendAll);
  $("friend-want").replaceChildren(
    ...(theirWant.length ? wantCovers(theirWant, true) : [el("p", { className: "meta" }, "Noch nichts auf dieser Liste.")])
  );

  // Reihen der Freundin (nur ansehen)
  friendSeriesLib = lib;
  const fGroups = seriesGroups(lib);
  const fBox = $("friend-series");
  fBox.hidden = !fGroups.size;
  if (fGroups.size) {
    const fOpen = el("button", { className: "want-open", type: "button" }, el("h3", {}, "Reihen"), el("span", { className: "meta" }, `${fGroups.size} ${fGroups.size === 1 ? "Reihe" : "Reihen"} ›`));
    const goSeries = () => { seriesFriendView = true; showTab("series"); };
    fOpen.onclick = goSeries;
    const fOrder = friend && Array.isArray(friend.series_order) ? friend.series_order : [];
    fBox.replaceChildren(el("div", { className: "shelf-head" }, fOpen), el("div", { className: "genre-covers" }, ...orderedSeries(fGroups, fOrder).map(([n, books]) => {
      const first = sortBooks(books, "series")[0];
      const tile = el("button", { className: "genre-cover", type: "button", title: n }, coverElement(first));
      tile.onclick = goSeries;
      return tile;
    })));
  }

  // Lieblingsbücher als Galerie
  try {
    friendProfileBooks = await fetchProfileBooks(friend.id);
  } catch (err) {
    friendProfileBooks = [];
  }
  renderShelf($("friend-shelf-favorite"), friendProfileBooks, "favorite", true, "Noch nichts eingetragen.");
}

function openProfileBook(item, readOnly) {
  const cfg = SHELVES[item.kind];
  const box = $("pb-content");
  const top = el("div", { className: "detail-top" });
  const cover = el("div", { className: "cover-slot" });
  cover.append(coverElement(item));
  top.append(cover, el("div", {}, el("h2", {}, item.title), el("div", { className: "meta" }, item.authors.join(", "))));
  box.replaceChildren(top);
  if (readOnly) {
    box.append(item.note ? el("p", { className: "pre" }, item.note) : el("p", { className: "meta" }, "Keine Notiz."));
  } else {
    const area = el("textarea", { rows: 4, maxLength: 500, placeholder: cfg.notePlaceholder });
    area.value = item.note;
    const msg = el("p", { className: "meta", role: "status" });
    const loanDate = item.kind === "borrowed" ? makeDateField(item.borrowedAt) : null;
    const save = el("button", { className: "btn", type: "button" }, "Speichern");
    save.onclick = async () => {
      if (loanDate && loanDate.bad()) {
        msg.textContent = "Bitte gib das Datum als TT.MM.JJJJ ein (z. B. 14.03.2026) oder lösche es ganz.";
        return;
      }
      save.disabled = true;
      const changes = { note: area.value.trim() || null };
      if (loanDate) changes.borrowed_at = loanDate.value();
      const { error } = await sb.from("profile_books").update(changes).eq("id", item.pbId);
      if (error) {
        msg.textContent = "Das hat nicht geklappt: " + error.message;
        save.disabled = false;
        return;
      }
      $("pb-dialog").close();
      renderProfile();
    };
    const remove = el("button", { className: "btn secondary", type: "button" }, "Entfernen");
    remove.onclick = async () => {
      if (!(await askConfirm("Dieses Buch aus der Liste entfernen?"))) return;
      const { error } = await sb.from("profile_books").delete().eq("id", item.pbId);
      if (error) {
        msg.textContent = "Das hat nicht geklappt: " + error.message;
        return;
      }
      $("pb-dialog").close();
      renderProfile();
    };
    if (loanDate) box.append(el("div", { className: "field" }, "Ausgeliehen am (optional)", loanDate.root));
    if (item.kind === "borrowed" && !item.note) setTimeout(() => area.focus(), 100);
    box.append(el("label", { className: "field" }, cfg.noteLabel, area), msg, el("div", { className: "actions" }, save, remove));
  }
  $("pb-dialog").showModal();
}
$("pb-close").onclick = () => $("pb-dialog").close();


function libraryMatches(query) {
  const q = (query || "").trim().toLowerCase();
  const list = myLibrary.filter((b) => !q || `${b.title} ${b.authors.join(" ")} ${b.isbn || ""}`.toLowerCase().includes(q));
  return list.map((b) => ({ ...b, entry: undefined })); // ohne Statuszeile, aber mit eigenem Cover
}

function showLibraryMatches() {
  const own = libraryMatches($("add-query").value).slice(0, 40);
  $("add-status").textContent = own.length ? `Aus deiner Bibliothek (${own.length}) – oder oben nach weiteren Büchern suchen` : "";
  $("add-results").replaceChildren(
    ...own.map((book) => {
      const card = bookCard(book, false);
      card.onclick = () => addProfileBook(addKind, book);
      return card;
    })
  );
}
$("add-query").addEventListener("input", () => {
  if (addKind) showLibraryMatches();
});

async function addProfileBook(kind, book) {
  $("add-status").textContent = "Speichere …";
  try {
    const { error: bookError } = await sb.from("books").upsert(bookToDb(book), { onConflict: "id", ignoreDuplicates: true });
    if (bookError) throw bookError;
    if (kind === "buddydone") {
      const dup = buddy.reads.find((r) => r.book_id === book.id || sameBook(r.book, book));
      if (dup) {
        $("add-status").textContent = dup.status === "done" ? "Dieses Buch steht schon unter Gemeinsam gelesen." : dup.status === "active" ? "Dieses Buch ist schon euer aktueller Buddy Read." : "Dieses Buch steht unter Next Read. Starte es dort als Buddy Read.";
        return;
      }
      const { data, error } = await sb.from("buddy_reads").insert({ book_id: book.id, status: "done", proposed_by: me.id }).select("id").single();
      if (error) throw error;
      $("add-dialog").close();
      addKind = null;
      await renderBuddy();
      if (data) openBuddyDone(data.id, "me");
      return;
    }
    if (kind === "buddy") {
      if (buddyProposals().length >= BUDDY_MAX) {
        $("add-status").textContent = `Es sind schon ${BUDDY_MAX} Vorschläge da. Nimm erst einen heraus.`;
        return;
      }
      const dup = buddy.reads.find((r) => r.status !== "done" && (r.book_id === book.id || sameBook(r.book, book)));
      if (dup) {
        $("add-status").textContent = dup.status === "active" ? "Dieses Buch ist schon euer aktueller Buddy Read." : "Dieses Buch steht schon unter Next Read.";
        return;
      }
      const { error } = await sb.from("buddy_reads").upsert({ book_id: book.id, status: "proposed", proposed_by: me.id, rank: buddy.reads.filter((r) => r.status === "proposed").length + 1 }, { onConflict: "book_id", ignoreDuplicates: true });
      if (error) throw error;
      $("add-dialog").close();
      addKind = null;
      await renderBuddy("light");
      openRankEditor();
      return;
    }
    const { error } = await sb.from("profile_books").upsert({ user_id: me.id, kind, book_id: book.id, ...(kind === "borrowed" ? { borrowed_at: todayLocal() } : {}) }, { onConflict: "user_id,kind,book_id", ignoreDuplicates: true });
    if (error) throw error;
    $("add-dialog").close();
    addKind = null;
    await renderProfile();
    // Ausgeliehen: gleich nach der Person fragen
    if (kind === "borrowed") {
      const item = profileBooks.find((i) => i.kind === "borrowed" && i.id === book.id);
      if (item) openProfileBook(item, false);
    }
  } catch (err) {
    $("add-status").textContent = "Das hat nicht geklappt: " + err.message;
  }
}

for (const btn of document.querySelectorAll(".shelf-add")) {
  btn.onclick = () => {
    addKind = btn.dataset.kind;
    $("import-open").hidden = true;
    $("add-title").textContent = SHELVES[addKind].add;
    $("add-query").value = "";
    $("add-status").textContent = "";
    $("add-dialog").showModal();
    showLibraryMatches();
    $("add-query").focus();
  };
}

$("open-settings").onclick = () => showTab("settings");
$("settings-back").onclick = () => showTab("profile");

// ---------- Profil / Einstellungen ----------

let appInfo = {};

async function renderSettings() {
  const { data } = await sb.auth.getUser();
  const email = data && data.user ? data.user.email : "";
  $("profile-info").textContent = `${me.display_name}${email ? " · " + email : ""}`;

  const { data: rows, error } = await sb.from("app_info").select("key, value");
  appInfo = {};
  if (!error) for (const r of rows || []) appInfo[r.key] = r.value;

  let number = (appInfo.support_whatsapp || "").replace(/\D/g, "");
  if (number.startsWith("00")) number = number.slice(2);
  else if (number.startsWith("0")) number = "49" + number.slice(1);
  const link = $("support-link");
  const webLink = $("support-link-web");
  if (number) {
    const text = encodeURIComponent("Hallo Lindi mir ist folgendes im BookClub aufgefallen: ");
    link.href = `whatsapp://send?phone=${number}&text=${text}`;
    link.removeAttribute("target");
    webLink.href = `https://wa.me/${number}?text=${text}`;
    link.hidden = false;
    webLink.hidden = false;
    $("support-status").textContent = "";
  } else {
    link.hidden = true;
    webLink.hidden = true;
    $("support-status").textContent = "Der Kontakt ist noch nicht eingerichtet.";
  }
  renderPagesMissing();
  const audioSet = $("set-audio-pages");
  if (audioSet) {
    audioSet.checked = statsAudio();
    audioSet.onchange = () => {
      try { localStorage.setItem(STATS_AUDIO_KEY, audioSet.checked ? "1" : "0"); } catch (e) {}
    };
  }
  $("impressum-note").textContent = appInfo.impressum_note || "";
  $("impressum-item").hidden = !appInfo.impressum_note;
}

$("pw-form").onsubmit = async (event) => {
  event.preventDefault();
  const status = $("pw-status");
  const pw = $("pw-new").value;
  if (pw.length < 8) {
    status.textContent = "Das Passwort braucht mindestens 8 Zeichen.";
    return;
  }
  if (pw !== $("pw-repeat").value) {
    status.textContent = "Die beiden Passwörter sind nicht gleich.";
    return;
  }
  status.textContent = "Speichere …";
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) {
    status.textContent = "Das hat nicht geklappt: " + error.message;
    return;
  }
  $("pw-form").reset();
  status.textContent = "Passwort geändert.";
};

$("mail-form").onsubmit = async (event) => {
  event.preventDefault();
  const status = $("mail-status");
  status.textContent = "Speichere …";
  const { error } = await sb.auth.updateUser({ email: $("mail-new").value.trim() });
  if (error) {
    status.textContent = "Das hat nicht geklappt: " + error.message;
    return;
  }
  $("mail-form").reset();
  status.textContent = "Fast fertig: Schau in dein Postfach und bestätige die Änderung über den Link in der E-Mail.";
};
$("tab-library").onclick = () => showTab("library");
$("tab-journal").onclick = () => showTab("journal");
$("tab-buddyhub").onclick = () => showTab("buddyhub");
$("lib-mine").onclick = () => {
  libView = "mine";
  renderLibrary();
};
$("lib-friend").onclick = () => {
  libView = "friend";
  renderLibrary();
};
$("close").onclick = () => $("detail").close();

// Beim Laden und Neuladen alle Suchfelder leeren (der Browser stellt sonst alte Eingaben wieder her)
function clearSearchFields() {
  $("add-form").reset();
  $("lib-search").value = "";
  $("lib-sort").value = "added";
  libQuery = "";
  libSort = "added";
}
clearSearchFields();
window.addEventListener("pageshow", clearSearchFields);
setTimeout(clearSearchFields, 0);

// Auf Login/Logout reagieren (nicht direkt in der Callback-Funktion auf Supabase warten)
sb.auth.onAuthStateChange((_event, session) => {
  setTimeout(async () => {
    await onSession(session);
    if (session) hideSplash();
    else showAuth();
  }, 0);
});

// Startbild: bleibt mindestens ~1,3 Sekunden sichtbar.
// Eingeloggt: es blendet aus. Ausgeloggt: das Buch wandert nach oben, darunter erscheint der Login.
function hideSplash() {
  const splash = $("splash");
  if (!splash || splash.dataset.leaving) return;
  splash.dataset.leaving = "1";
  splash.dataset.shown = "1";
  document.body.classList.remove("auth-mode", "auth-up", "auth-instant");
  const wait = Math.max(0, 500 - performance.now());
  setTimeout(() => {
    splash.classList.add("leave");
    setTimeout(() => {
      splash.hidden = true;
      delete splash.dataset.leaving;
    }, 220);
  }, wait);
}

function showAuth() {
  const splash = $("splash");
  const first = !splash.dataset.shown;
  splash.dataset.shown = "1";
  delete splash.dataset.leaving;
  splash.hidden = false;
  splash.classList.remove("leave");
  if (splash.classList.contains("up")) {
    document.body.classList.add("auth-mode", "auth-up", "auth-instant");
    return;
  }
  // Erst das Logo als Vollbild, dann wandert es nach oben, danach erscheint das Formular
  const wait = first ? Math.max(0, 1800 - performance.now()) : 0;
  if (!first) {
    splash.classList.add("instant");
    document.body.classList.add("auth-instant");
  }
  setTimeout(() => {
    document.body.classList.add("auth-mode");
    splash.classList.add("up");
    document.body.classList.add("auth-up");
  }, wait);
}
setTimeout(() => {
  if (!$("splash").dataset.shown) showAuth();
}, 8000); // Sicherheitsnetz, falls etwas hängt


// Farbwelt (Petrol / Dunkel / Flieder hell / Flieder dunkel)
const THEMES = {
  petrol: { bar: "#345457", set: "petrol" },
  dark: { bar: "#345457", set: "petrol" },
  "flieder-hell": { bar: "#44435d", set: "flieder" },
  "flieder-dunkel": { bar: "#44435d", set: "flieder" },
  pastel: { bar: "#866886", set: "pastel" },
};
const THEME_ASSETS = {
  petrol: { fav: "assets/favicon-32.png?v=2", touch: "assets/apple-touch-icon.png?v=2", book: "assets/header-book.png", word: "assets/header-bookclub.png" },
  flieder: { fav: "assets/favicon-flieder-32.png?v=1", touch: "assets/apple-touch-icon-flieder.png?v=1", book: "assets/header-book-flieder.png?v=1", word: "assets/header-bookclub.png" },
  pastel: { fav: "assets/favicon-pastel-32.png?v=1", touch: "assets/apple-touch-icon-pastel.png?v=1", book: "assets/header-book-pastel.png?v=1", word: "assets/header-bookclub.png" },
};
function applyTheme(t) {
  if (!THEMES[t]) t = "petrol";
  if (t === "petrol") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
  try { localStorage.setItem("coread-theme", t); } catch (e) {}
  document.querySelectorAll("[data-theme-pick]").forEach((b) => {
    const on = b.dataset.themePick === t;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const meta = $("theme-meta"); if (meta) meta.setAttribute("content", THEMES[t].bar);
  const set = THEME_ASSETS[THEMES[t].set];
  const fav = $("fav-link"), touch = $("touch-link"), li = $("logo-img"), lw = $("logo-word");
  if (fav) fav.setAttribute("href", set.fav);
  if (touch) touch.setAttribute("href", set.touch);
  if (li) li.setAttribute("src", set.book);
  if (lw) lw.setAttribute("src", set.word);
}
document.querySelectorAll("[data-theme-pick]").forEach((b) => { b.onclick = () => applyTheme(b.dataset.themePick); });
applyTheme(document.documentElement.getAttribute("data-theme") || "petrol");
loadDeals();

// iOS scrollt beim Fokussieren eines Feldes manchmal seitlich: sofort zurücksetzen
document.addEventListener("focusin", (ev) => {
  const d = ev.target.closest && ev.target.closest("#detail");
  if (!d) return;
  setTimeout(() => {
    for (const n of [d, $("detail-content"), document.scrollingElement]) if (n && n.scrollLeft) n.scrollLeft = 0;
  }, 50);
});
// Falls doch etwas seitlich verrutscht: sofort zurück
document.addEventListener("scroll", (ev) => {
  const t = ev.target;
  if (t && t.nodeType === 1 && t.closest && t.closest("#detail") && t.scrollLeft && !t.closest(".cover-choices")) t.scrollLeft = 0;
}, true);
