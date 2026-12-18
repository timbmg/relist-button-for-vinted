/*
 * Relist Button for Vinted: content script.
 *
 * It runs in the page's MAIN world (see manifest.json), so every request goes
 * through the same fetch stack, cookies and anti-bot wrapper as Vinted's own
 * web app. The requests mirror what Vinted's upload form sends:
 *
 *   GET  /api/v2/item_upload/items/:id     load the item as the edit form sees it
 *   POST /api/v2/photos                    upload each photo (multipart)
 *   POST /api/v2/item_upload/items         create the new listing
 *   POST /api/v2/items/:id/delete          delete the original (optional)
 *   PUT  /api/v2/items/:id/is_hidden       or hide it instead (optional)
 *   GET  /api/v2/wardrobe/:user/items      on your profile: which items can be relisted
 *
 * Nothing runs on its own: every write starts from a click in the dialog.
 */
(() => {
  'use strict';

  if (window.__vintedRelist) return; // already injected in this page

  const VERSION = '1.1.2';
  const API_BASE = '/api/v2';
  const REFRESH_URL = '/web/api/auth/refresh';

  // Vinted's web client sends a static X-CSRF-Token baked into its JS bundle.
  // We read it from the bundle at runtime; this copy is only the fallback.
  const FALLBACK_CSRF_TOKEN = '75f6c9fa-dc8e-4e52-a000-e09dd4084b3e';
  const CSRF_IN_BUNDLE_RE =
    /["']X-CSRF-Token["']\s*,\s*["']([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']/i;

  // Same limits Vinted's own uploader applies before uploading a photo.
  const MAX_PHOTO_SIDE = 1600;
  const JPEG_QUALITY = 0.95;

  // Vinted's "Other" model collection: the model name is a free-text suggestion.
  const OTHER_MODEL_COLLECTION_ID = 2;

  // Pacing. Vinted publishes no limits, so these are deliberately conservative:
  // they keep the extension's traffic close to someone using the site by hand
  // and far from what bulk-relisting tools do.
  const DAY_MS = 24 * 3600 * 1000;
  const STEP_PAUSE_MS = 600; // between photo uploads, and before each following write
  const COOLDOWN_MS = 60 * 1000; // between two relists
  const RATE_LIMIT_PAUSE_MS = 10 * 60 * 1000; // after a 429, or longer if Vinted asks for it
  const BUSY_DAY_COUNT = 10; // relists within 24 hours before the dialog warns
  const VERIFY_DELAYS_MS = [1500, 4000, 8000]; // wardrobe lookups after an unclear create
  const KEY_GUARD_MS = 700; // Enter/Space on the dialog is ignored this long after the main button turns on

  // /items/123, /items/123-some-title, /items/123/edit, optionally /xx/ or /xx-yy/ first.
  const ITEM_PATH_RE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?items\/(\d+)(?:-[^/]*)?(?:\/edit)?\/?$/i;
  // /member/123 or /member/123-login: a profile with its wardrobe.
  const MEMBER_PATH_RE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?member\/(\d+)(?:-[^/]*)?\/?$/i;

  // Buttons Vinted only renders on your own item page. The Relist button goes
  // right after "Edit listing", or after the last of these if that is missing.
  const OWNER_CONTROLS = ['item-bump-button', 'item-hide-button', 'item-edit-button', 'item-delete-button']
    .map((id) => `[data-testid="${id}"]`)
    .join(',');
  const EDIT_BUTTON = '[data-testid="item-edit-button"]';

  // On your own profile, every item card has a bump button in its footer.
  const BUMP_BUTTON = '[data-testid="bump-button"]';
  const CARD_FOOTER_RE = /^product-item-id-(\d+)--footer$/;
  const WARDROBE_PAGE_SIZE = 96;
  const WARDROBE_MAX_PAGES = 20;
  const WARDROBE_PAGE_GAP_MS = 1000; // between two wardrobe pages on your profile
  const WARDROBE_MAX_MISSES = 2; // pages in a row without any of the cards we look for

  const AFTER_KEY = 'vintedRelist.afterRelist';
  const AFTER_OPTIONS = ['delete', 'hide', 'keep'];
  const RELISTED_KEY = 'vintedRelist.relisted';
  const RELISTED_TTL_MS = 30 * DAY_MS;
  const HISTORY_KEY = 'vintedRelist.history'; // when recent relists happened
  const PAUSE_KEY = 'vintedRelist.pausedUntil'; // set after Vinted rate-limits us
  const UNCLEAR_KEY = 'vintedRelist.unclear'; // creates whose outcome we could not tell

  // ---------------------------------------------------------------------------
  // Text
  // ---------------------------------------------------------------------------

  const STRINGS = {
    en: {
      button: 'Relist',
      buttonTitle: 'Relist this item as a new listing',
      title: 'Relist item',
      photos: (n) => `${n} photo${n === 1 ? '' : 's'}`,
      price: 'Price',
      afterLabel: 'Then, the original listing:',
      afterDelete: 'Delete it',
      afterHide: 'Hide it',
      afterKeep: 'Keep it',
      note: 'Favourites, views and messages are not carried over to the new listing.',
      relisted: 'Relisted',
      cancel: 'Cancel',
      start: 'Relist now',
      retry: 'Try again',
      close: 'Close',
      wait: (t) => `Wait ${t}`,
      loading: 'Loading item…',
      copyingPhoto: (i, n) => `Copying photo ${i} of ${n}…`,
      creating: 'Creating the new listing…',
      deleting: 'Deleting the original…',
      hiding: 'Hiding the original…',
      verifying: 'Checking whether the new listing was created…',
      done: 'Done! Opening the new listing…',
      doneHere: 'Done! The new listing is live.',
      openNew: 'Open the new listing',
      cooldownHint: 'To protect your account, there is a one-minute break between relists.',
      pausedHint: 'Vinted limited requests a moment ago, so relisting is paused for a few minutes.',
      busyDay: (n) => `You have relisted ${n} items in the last 24 hours. Relisting many items in a short time can get your account flagged by Vinted.`,
      alreadyRelisted: 'You already relisted this item. Relisting it again creates another copy.',
      warnDelete: 'The new listing is live, but the original could not be deleted:',
      warnHide: 'The new listing is live, but the original could not be hidden:',
      retryDelete: 'Retry deleting',
      retryHide: 'Retry hiding',
      errLoad: 'Could not load the item',
      errNoPhotos: 'This item has no photos to copy.',
      errDraft: 'Drafts cannot be relisted.',
      errNotForSale: 'Sold or reserved items cannot be relisted.',
      errStatus: 'Could not check whether this item is sold or reserved',
      errPrice: 'Enter a valid price.',
      errPhoto: (i) => `Could not copy photo ${i}`,
      errCreate: 'Could not create the new listing',
      errUnclear: 'It is unclear whether the new listing was created. “Try again” first checks your items and only creates it if it is not there.',
      errAuth: 'You are not logged in (any more). Reload the page, log in and try again.',
      errBlocked: 'Vinted refused the request (HTTP 403). Reload the page and try again.',
      errChallenge: 'Vinted wants to check that you are not a robot. Reload the page, complete the check if one appears, then try again.',
      errRateLimited: 'Vinted is limiting requests right now (HTTP 429). Wait a few minutes, then try again.',
      errNetwork: 'Network error',
    },
    de: {
      button: 'Neu einstellen',
      buttonTitle: 'Diesen Artikel als neues Angebot einstellen',
      title: 'Artikel neu einstellen',
      photos: (n) => `${n} Foto${n === 1 ? '' : 's'}`,
      price: 'Preis',
      afterLabel: 'Danach das alte Angebot:',
      afterDelete: 'Löschen',
      afterHide: 'Verbergen',
      afterKeep: 'Behalten',
      note: 'Favoriten, Aufrufe und Nachrichten werden nicht ins neue Angebot übernommen.',
      relisted: 'Neu eingestellt',
      cancel: 'Abbrechen',
      start: 'Jetzt neu einstellen',
      retry: 'Erneut versuchen',
      close: 'Schließen',
      wait: (t) => `Noch ${t}`,
      loading: 'Artikel wird geladen…',
      copyingPhoto: (i, n) => `Foto ${i} von ${n} wird kopiert…`,
      creating: 'Neues Angebot wird erstellt…',
      deleting: 'Altes Angebot wird gelöscht…',
      hiding: 'Altes Angebot wird verborgen…',
      verifying: 'Prüfe, ob das neue Angebot erstellt wurde…',
      done: 'Fertig! Das neue Angebot wird geöffnet…',
      doneHere: 'Fertig! Das neue Angebot ist online.',
      openNew: 'Neues Angebot öffnen',
      cooldownHint: 'Zum Schutz deines Kontos liegt zwischen zwei Neueinstellungen eine Minute Pause.',
      pausedHint: 'Vinted hat gerade Anfragen begrenzt, deshalb ist das Neueinstellen für ein paar Minuten pausiert.',
      busyDay: (n) => `Du hast in den letzten 24 Stunden ${n} Artikel neu eingestellt. Viele Neueinstellungen in kurzer Zeit können dazu führen, dass Vinted dein Konto markiert.`,
      alreadyRelisted: 'Du hast diesen Artikel schon neu eingestellt. Noch einmal erstellt eine weitere Kopie.',
      warnDelete: 'Das neue Angebot ist online, aber das alte konnte nicht gelöscht werden:',
      warnHide: 'Das neue Angebot ist online, aber das alte konnte nicht verborgen werden:',
      retryDelete: 'Erneut löschen',
      retryHide: 'Erneut verbergen',
      errLoad: 'Der Artikel konnte nicht geladen werden',
      errNoPhotos: 'Dieser Artikel hat keine Fotos zum Kopieren.',
      errDraft: 'Entwürfe können nicht neu eingestellt werden.',
      errNotForSale: 'Verkaufte oder reservierte Artikel können nicht neu eingestellt werden.',
      errStatus: 'Es konnte nicht geprüft werden, ob der Artikel verkauft oder reserviert ist',
      errPrice: 'Bitte einen gültigen Preis eingeben.',
      errPhoto: (i) => `Foto ${i} konnte nicht kopiert werden`,
      errCreate: 'Das neue Angebot konnte nicht erstellt werden',
      errUnclear: 'Unklar, ob das neue Angebot erstellt wurde. „Erneut versuchen“ prüft zuerst deine Artikel und erstellt es nur, wenn es fehlt.',
      errAuth: 'Du bist nicht (mehr) eingeloggt. Lade die Seite neu, melde dich an und versuche es noch einmal.',
      errBlocked: 'Vinted hat die Anfrage abgelehnt (HTTP 403). Lade die Seite neu und versuche es noch einmal.',
      errChallenge: 'Vinted möchte prüfen, dass du kein Roboter bist. Lade die Seite neu, schließe die Prüfung ab, falls eine erscheint, und versuche es dann noch einmal.',
      errRateLimited: 'Vinted begrenzt gerade die Anfragen (HTTP 429). Warte ein paar Minuten und versuche es dann noch einmal.',
      errNetwork: 'Netzwerkfehler',
    },
    fr: {
      button: 'Remettre en vente',
      buttonTitle: 'Remettre cet article en vente comme nouvelle annonce',
      title: "Remettre l'article en vente",
      photos: (n) => `${n} photo${n > 1 ? 's' : ''}`,
      price: 'Prix',
      afterLabel: "Ensuite, l'annonce d'origine :",
      afterDelete: 'La supprimer',
      afterHide: 'La masquer',
      afterKeep: 'La garder',
      note: 'Les favoris, vues et messages ne sont pas repris dans la nouvelle annonce.',
      relisted: 'Remis en vente',
      cancel: 'Annuler',
      start: 'Remettre en vente',
      retry: 'Réessayer',
      close: 'Fermer',
      wait: (t) => `Patiente ${t}`,
      loading: "Chargement de l'article…",
      copyingPhoto: (i, n) => `Copie de la photo ${i} sur ${n}…`,
      creating: 'Création de la nouvelle annonce…',
      deleting: "Suppression de l'annonce d'origine…",
      hiding: "Masquage de l'annonce d'origine…",
      verifying: 'Vérification de la création de la nouvelle annonce…',
      done: 'Terminé ! Ouverture de la nouvelle annonce…',
      doneHere: 'Terminé ! La nouvelle annonce est en ligne.',
      openNew: 'Ouvrir la nouvelle annonce',
      cooldownHint: 'Pour protéger ton compte, une pause d’une minute est respectée entre deux remises en vente.',
      pausedHint: 'Vinted vient de limiter les requêtes : les remises en vente sont en pause pendant quelques minutes.',
      busyDay: (n) => `Tu as remis ${n} articles en vente au cours des dernières 24 heures. Remettre beaucoup d'articles en vente en peu de temps peut amener Vinted à signaler ton compte.`,
      alreadyRelisted: 'Tu as déjà remis cet article en vente. Recommencer créera une autre copie.',
      warnDelete: "La nouvelle annonce est en ligne, mais l'annonce d'origine n'a pas pu être supprimée :",
      warnHide: "La nouvelle annonce est en ligne, mais l'annonce d'origine n'a pas pu être masquée :",
      retryDelete: 'Réessayer la suppression',
      retryHide: 'Réessayer de masquer',
      errLoad: "Impossible de charger l'article",
      errNoPhotos: "Cet article n'a aucune photo à copier.",
      errDraft: 'Les brouillons ne peuvent pas être remis en vente.',
      errNotForSale: 'Les articles vendus ou réservés ne peuvent pas être remis en vente.',
      errStatus: "Impossible de vérifier si l'article est vendu ou réservé",
      errPrice: 'Saisis un prix valide.',
      errPhoto: (i) => `Impossible de copier la photo ${i}`,
      errCreate: 'Impossible de créer la nouvelle annonce',
      errUnclear: "Impossible de savoir si la nouvelle annonce a été créée. « Réessayer » vérifie d'abord tes articles et ne la crée que si elle n'y est pas.",
      errAuth: "Tu n'es plus connecté·e. Recharge la page, connecte-toi et réessaie.",
      errBlocked: 'Vinted a refusé la requête (HTTP 403). Recharge la page et réessaie.',
      errChallenge: "Vinted veut vérifier que tu n'es pas un robot. Recharge la page, effectue la vérification si elle s'affiche, puis réessaie.",
      errRateLimited: 'Vinted limite les requêtes en ce moment (HTTP 429). Attends quelques minutes, puis réessaie.',
      errNetwork: 'Erreur réseau',
    },
    it: {
      button: 'Ripubblica',
      buttonTitle: 'Ripubblica questo articolo come nuovo annuncio',
      title: "Ripubblica l'articolo",
      photos: (n) => `${n} foto`,
      price: 'Prezzo',
      afterLabel: "Poi, l'annuncio originale:",
      afterDelete: 'Eliminalo',
      afterHide: 'Nascondilo',
      afterKeep: "Lascialo com'è",
      note: 'I preferiti, le visualizzazioni e i messaggi non passano al nuovo annuncio.',
      relisted: 'Ripubblicato',
      cancel: 'Annulla',
      start: 'Ripubblica ora',
      retry: 'Riprova',
      close: 'Chiudi',
      wait: (t) => `Attendi ${t}`,
      loading: "Sto caricando l'articolo…",
      copyingPhoto: (i, n) => `Sto copiando la foto ${i} di ${n}…`,
      creating: 'Sto creando il nuovo annuncio…',
      deleting: "Sto eliminando l'annuncio originale…",
      hiding: "Sto nascondendo l'annuncio originale…",
      verifying: 'Sto controllando se il nuovo annuncio è stato creato…',
      done: 'Fatto! Apro il nuovo annuncio…',
      doneHere: 'Fatto! Il nuovo annuncio è online.',
      openNew: 'Apri il nuovo annuncio',
      cooldownHint: "Per proteggere il tuo account, tra una ripubblicazione e l'altra c'è una pausa di un minuto.",
      pausedHint: 'Vinted ha appena limitato le richieste, quindi le ripubblicazioni sono in pausa per qualche minuto.',
      busyDay: (n) => `Hai ripubblicato ${n} articoli nelle ultime 24 ore. Ripubblicare molti articoli in poco tempo può portare Vinted a segnalare il tuo account.`,
      alreadyRelisted: "Hai già ripubblicato questo articolo. Se lo ripubblichi ancora, verrà creata un'altra copia.",
      warnDelete: "Il nuovo annuncio è online, ma non è stato possibile eliminare quello originale:",
      warnHide: "Il nuovo annuncio è online, ma non è stato possibile nascondere quello originale:",
      retryDelete: 'Riprova a eliminare',
      retryHide: 'Riprova a nascondere',
      errLoad: "Impossibile caricare l'articolo",
      errNoPhotos: 'Questo articolo non ha foto da copiare.',
      errDraft: 'Le bozze non possono essere ripubblicate.',
      errNotForSale: 'Gli articoli venduti o riservati non possono essere ripubblicati.',
      errStatus: "Impossibile verificare se l'articolo è venduto o riservato",
      errPrice: 'Inserisci un prezzo valido.',
      errPhoto: (i) => `Impossibile copiare la foto ${i}`,
      errCreate: 'Impossibile creare il nuovo annuncio',
      errUnclear: 'Non è chiaro se il nuovo annuncio sia stato creato. «Riprova» controlla prima i tuoi articoli e lo crea solo se manca.',
      errAuth: 'Non hai effettuato l’accesso o la sessione è scaduta. Ricarica la pagina, accedi e riprova.',
      errBlocked: 'Vinted ha rifiutato la richiesta (HTTP 403). Ricarica la pagina e riprova.',
      errChallenge: 'Vinted vuole verificare che tu non sia un robot. Ricarica la pagina, completa la verifica se compare, poi riprova.',
      errRateLimited: 'Vinted sta limitando le richieste (HTTP 429). Aspetta qualche minuto, poi riprova.',
      errNetwork: 'Errore di rete',
    },
    nl: {
      button: 'Opnieuw plaatsen',
      buttonTitle: 'Plaats dit artikel opnieuw als nieuwe advertentie',
      title: 'Artikel opnieuw plaatsen',
      photos: (n) => `${n} foto${n === 1 ? '' : "'s"}`,
      price: 'Prijs',
      afterLabel: 'Daarna de oorspronkelijke advertentie:',
      afterDelete: 'Verwijderen',
      afterHide: 'Verbergen',
      afterKeep: 'Laten staan',
      note: 'Favorieten, weergaven en berichten gaan niet mee naar de nieuwe advertentie.',
      relisted: 'Opnieuw geplaatst',
      cancel: 'Annuleren',
      start: 'Nu opnieuw plaatsen',
      retry: 'Opnieuw proberen',
      close: 'Sluiten',
      wait: (t) => `Wacht ${t}`,
      loading: 'Artikel wordt geladen…',
      copyingPhoto: (i, n) => `Foto ${i} van ${n} wordt gekopieerd…`,
      creating: 'Nieuwe advertentie wordt gemaakt…',
      deleting: 'Oorspronkelijke advertentie wordt verwijderd…',
      hiding: 'Oorspronkelijke advertentie wordt verborgen…',
      verifying: 'Controleren of de nieuwe advertentie is gemaakt…',
      done: 'Klaar! De nieuwe advertentie wordt geopend…',
      doneHere: 'Klaar! De nieuwe advertentie staat online.',
      openNew: 'Nieuwe advertentie openen',
      cooldownHint: 'Om je account te beschermen kun je maar één artikel per minuut opnieuw plaatsen.',
      pausedHint: 'Vinted heeft zojuist het aantal verzoeken beperkt. Opnieuw plaatsen is daarom een paar minuten gepauzeerd.',
      busyDay: (n) => `Je hebt in de afgelopen 24 uur ${n} artikelen opnieuw geplaatst. Als je veel artikelen in korte tijd opnieuw plaatst, kan Vinted je account als verdacht markeren.`,
      alreadyRelisted: 'Je hebt dit artikel al opnieuw geplaatst. Als je het nog een keer plaatst, wordt er nog een kopie gemaakt.',
      warnDelete: 'De nieuwe advertentie staat online, maar de oorspronkelijke kon niet worden verwijderd:',
      warnHide: 'De nieuwe advertentie staat online, maar de oorspronkelijke kon niet worden verborgen:',
      retryDelete: 'Opnieuw verwijderen',
      retryHide: 'Opnieuw verbergen',
      errLoad: 'Het artikel kon niet worden geladen',
      errNoPhotos: "Dit artikel heeft geen foto's om te kopiëren.",
      errDraft: 'Concepten kunnen niet opnieuw worden geplaatst.',
      errNotForSale: 'Verkochte of gereserveerde artikelen kunnen niet opnieuw worden geplaatst.',
      errStatus: 'Kon niet controleren of het artikel verkocht of gereserveerd is',
      errPrice: 'Voer een geldige prijs in.',
      errPhoto: (i) => `Foto ${i} kon niet worden gekopieerd`,
      errCreate: 'De nieuwe advertentie kon niet worden gemaakt',
      errUnclear: 'Het is onduidelijk of de nieuwe advertentie is gemaakt. ‘Opnieuw proberen’ controleert eerst je artikelen en maakt hem alleen als hij er nog niet is.',
      errAuth: 'Je bent niet (meer) ingelogd. Laad de pagina opnieuw, log in en probeer het nog eens.',
      errBlocked: 'Vinted heeft het verzoek geweigerd (HTTP 403). Laad de pagina opnieuw en probeer het nog eens.',
      errChallenge: 'Vinted wil controleren of je geen robot bent. Laad de pagina opnieuw, voltooi de controle als die verschijnt en probeer het dan nog eens.',
      errRateLimited: 'Vinted beperkt op dit moment het aantal verzoeken (HTTP 429). Wacht een paar minuten en probeer het dan nog eens.',
      errNetwork: 'Netwerkfout',
    },
  };

  // Vinted's own language setting, e.g. "de-DE" or "en-IT" (English on vinted.it).
  function getLocale() {
    const meta = document.querySelector('meta[name="iso-locale"]');
    return (meta && meta.getAttribute('content')) || document.documentElement.lang || '';
  }

  const T = (() => {
    const lang = (getLocale() || navigator.language || 'en').slice(0, 2).toLowerCase();
    return { ...STRINGS.en, ...(STRINGS[lang] || {}) };
  })();

  // ---------------------------------------------------------------------------
  // Pacing and local bookkeeping (all in this site's localStorage)
  // ---------------------------------------------------------------------------

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function readJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value === null || value === undefined ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage blocked
    }
  }

  // Times of recent relists. Entries from the future (the clock was turned back)
  // count as now, so a clock change can't skip the break.
  function recentRelists() {
    const now = Date.now();
    const list = readJson(HISTORY_KEY, []);
    return Array.isArray(list)
      ? list.filter((t) => typeof t === 'number' && Number.isFinite(t)).map((t) => Math.min(t, now)).filter((t) => now - t < DAY_MS)
      : [];
  }

  // A relist is noted when it starts, so other tabs wait too while it runs.
  // Returns the entry, to move it to the end of the run or drop it.
  function noteRelist() {
    const stamp = Date.now();
    writeJson(HISTORY_KEY, [...recentRelists(), stamp]);
    return stamp;
  }

  // keep: the run may have created a listing (the break counts from now);
  // otherwise nothing was created and the entry goes.
  function settleRelist(stamp, keep) {
    const list = recentRelists();
    const i = list.indexOf(Math.min(stamp, Date.now()));
    if (i === -1) return;
    if (keep) list[i] = Date.now();
    else list.splice(i, 1);
    writeJson(HISTORY_KEY, list);
  }

  // A pause saved while the clock was far ahead can't last more than a day.
  function pausedUntil() {
    const until = readJson(PAUSE_KEY, 0);
    return typeof until === 'number' && Number.isFinite(until) ? Math.min(until, Date.now() + DAY_MS) : 0;
  }

  function pauseRelisting(ms) {
    const until = Date.now() + Math.min(DAY_MS, Math.max(RATE_LIMIT_PAUSE_MS, ms || 0));
    if (until > pausedUntil()) writeJson(PAUSE_KEY, until);
  }

  // How long until the next relist may start, and why. pauseOnly: for retrying
  // the last step of a relist that already happened.
  function waitBeforeRelist({ pauseOnly = false } = {}) {
    const now = Date.now();
    if (pauseOnly) {
      const paused = pausedUntil() - now;
      return paused > 0 ? { ms: paused, reason: 'paused' } : { ms: 0, reason: null };
    }
    const cooldown = Math.max(0, ...recentRelists()) + COOLDOWN_MS - now;
    const paused = pausedUntil() - now;
    if (paused > 0 && paused >= cooldown) return { ms: paused, reason: 'paused' };
    if (cooldown > 0) return { ms: cooldown, reason: 'cooldown' };
    return { ms: 0, reason: null };
  }

  function retryAfterMs(header) {
    if (!header) return 0;
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(header);
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
  }

  // Remember relisted items for a while, so reopening the dialog on an original
  // that is still there warns before a second copy is made.
  function readRelisted() {
    const all = readJson(RELISTED_KEY, {});
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  }

  function rememberRelisted(originalId, newId) {
    const now = Date.now();
    const all = readRelisted();
    for (const [k, v] of Object.entries(all)) if (!v || now - v.at > RELISTED_TTL_MS) delete all[k];
    all[originalId] = { newId, at: now };
    writeJson(RELISTED_KEY, all);
  }

  function relistedAs(originalId) {
    const entry = readRelisted()[originalId];
    return entry && Date.now() - entry.at <= RELISTED_TTL_MS ? entry.newId : null;
  }

  // Creates whose outcome stayed unclear: the photos they used, so "Try again"
  // can look for that listing before it makes another one.
  function readUnclear() {
    const all = readJson(UNCLEAR_KEY, {});
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  }

  function unclearAttempt(originalId) {
    const entry = readUnclear()[originalId];
    const fresh = entry && Array.isArray(entry.photoIds) && entry.photoIds.length && Math.abs(Date.now() - entry.at) < DAY_MS;
    return fresh ? entry.photoIds : null;
  }

  function setUnclearAttempt(originalId, photoIds) {
    const now = Date.now();
    const all = readUnclear();
    for (const [k, v] of Object.entries(all)) if (!v || Math.abs(now - v.at) >= DAY_MS) delete all[k];
    if (photoIds) all[originalId] = { photoIds, at: now };
    else delete all[originalId];
    writeJson(UNCLEAR_KEY, all);
  }

  // ---------------------------------------------------------------------------
  // Vinted API
  // ---------------------------------------------------------------------------

  class ApiError extends Error {
    // kind: null, 'rateLimited' (HTTP 429) or 'challenge' (bot check)
    constructor(status, data, kind = null) {
      super(describeApiError(status, data, kind));
      this.name = 'ApiError';
      this.status = status;
      this.data = data;
      this.kind = kind;
    }
  }

  function describeApiError(status, data, kind) {
    if (kind === 'rateLimited') return T.errRateLimited;
    if (kind === 'challenge') return T.errChallenge;
    if (data && Array.isArray(data.errors) && data.errors.length) {
      const parts = data.errors
        .map((e) => (e && (e.value || e.message || e.field)) || '')
        .filter((s) => typeof s === 'string' && s);
      if (parts.length) return parts.join(' · ');
    }
    if (status === 401) return T.errAuth;
    if (data && typeof data.message === 'string' && data.message) return data.message;
    if (status === 403) return T.errBlocked;
    return `HTTP ${status}`;
  }

  // Vinted's bot protection (DataDome) answers 403 with a link to its captcha
  // page instead of a normal API error. We never try to get past it: the person
  // solves it on the page, then tries again.
  function isChallenge(res, data) {
    if (res.status !== 403) return false;
    if (data && typeof data.url === 'string' && /captcha-delivery\.com|datadome/i.test(data.url)) return true;
    return /protected/i.test(res.headers.get('x-datadome') || '') && !(data && typeof data.code === 'number');
  }

  let csrfTokenPromise = null;

  function getCsrfToken() {
    if (!csrfTokenPromise) csrfTokenPromise = discoverCsrfToken();
    return csrfTokenPromise;
  }

  // Scan the page's own (already cached) JS bundles for the token the web app sends.
  async function discoverCsrfToken() {
    const urls = new Set();
    for (const script of document.scripts) if (script.src) urls.add(script.src);
    for (const entry of performance.getEntriesByType('resource')) {
      if (entry.initiatorType === 'script' || /\.js(?:[?#]|$)/.test(entry.name)) urls.add(entry.name);
    }
    const candidates = [...urls].filter((url) => {
      try {
        const u = new URL(url, location.href);
        return u.origin === location.origin || /(?:^|\.)vinted\.com$/.test(u.hostname);
      } catch {
        return false;
      }
    });
    if (!candidates.length) return FALLBACK_CSRF_TOKEN;
    const found = Promise.any(
      candidates.map(async (url) => {
        const res = await fetch(url, { credentials: 'omit' });
        const match = CSRF_IN_BUNDLE_RE.exec(await res.text());
        if (!match) throw new Error('not here');
        return match[1];
      })
    );
    const timeout = sleep(8000).then(() => FALLBACK_CSRF_TOKEN);
    return Promise.race([found, timeout]).catch(() => FALLBACK_CSRF_TOKEN);
  }

  let refreshPromise = null;

  // What Vinted's client does on a 401: refresh the session cookie, then retry once.
  function refreshSession() {
    if (!refreshPromise) {
      refreshPromise = (async () => {
        try {
          const headers = { Accept: 'application/json', 'X-CSRF-Token': await getCsrfToken() };
          const locale = getLocale();
          if (locale) headers.Locale = locale;
          const res = await fetch(location.origin + REFRESH_URL, { method: 'POST', headers, credentials: 'include' });
          const data = await res.json().catch(() => null);
          return res.ok && !(data && data.errors);
        } catch {
          return false;
        }
      })();
      refreshPromise.finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  }

  async function api(method, path, { json, body, headers = {}, allowRefresh = true } = {}) {
    const requestHeaders = { Accept: 'application/json, text/plain, */*', ...headers };
    const locale = getLocale();
    if (locale) requestHeaders.Locale = locale;
    if (method !== 'GET') requestHeaders['X-CSRF-Token'] = await getCsrfToken();
    let requestBody = body;
    if (json !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(json);
    }

    let res;
    try {
      res = await fetch(location.origin + API_BASE + path, {
        method,
        headers: requestHeaders,
        body: requestBody,
        credentials: 'include',
      });
    } catch (err) {
      throw new Error(`${T.errNetwork} (${err && err.message ? err.message : err})`);
    }

    if (res.status === 401 && allowRefresh && (await refreshSession())) {
      return api(method, path, { json, body, headers, allowRefresh: false });
    }

    const text = await res.text().catch(() => '');
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null; // e.g. an HTML error page
    }
    if (res.status === 429) {
      pauseRelisting(retryAfterMs(res.headers.get('Retry-After')));
      throw new ApiError(res.status, data, 'rateLimited');
    }
    if (isChallenge(res, data)) throw new ApiError(res.status, data, 'challenge');
    if (!res.ok || (data && typeof data.code === 'number' && data.code !== 0)) {
      throw new ApiError(res.status, data);
    }
    return data;
  }

  function loadEditableItem(itemId) {
    return api('GET', `/item_upload/items/${itemId}`);
  }

  // ---------------------------------------------------------------------------
  // Relisting
  // ---------------------------------------------------------------------------

  function amountOf(price) {
    if (price && typeof price === 'object') return price.amount;
    return price;
  }

  function currencyOf(item) {
    return item.currency || (item.price && item.price.currency_code) || 'EUR';
  }

  function normalizeParcel(parcel) {
    if (!parcel || typeof parcel !== 'object') return null;
    const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
    const d = parcel.dimensions || {};
    const out = {
      dimensions: { height: num(d.height), length: num(d.length), width: num(d.width) },
      weight: num(parcel.weight),
    };
    const empty = out.weight === null && Object.values(out.dimensions).every((v) => v === null);
    return empty ? null : out;
  }

  // Build the body of POST /item_upload/items the way Vinted's upload form does.
  function buildCreatePayload(item, parcel, assignedPhotos, uploadSessionId, priceOverride) {
    const price = priceOverride != null ? priceOverride : amountOf(item.price);
    const brand = item.brand_dto || null;
    const newItem = {
      currency: currencyOf(item),
      temp_uuid: uploadSessionId,
      title: item.title,
      description: item.description ?? '',
      brand_id: item.brand_id ?? (brand && brand.id) ?? null,
      brand: (brand && brand.title) ?? null,
      catalog_id: item.catalog_id,
      isbn: item.isbn ?? null,
      imei: item.imei ?? null,
      price: price === null || price === undefined || price === '' ? null : String(price),
      package_size_id: item.package_size_id ?? null,
      shipment_prices: {
        domestic: item.domestic_shipment_price ?? (item.shipment_prices && item.shipment_prices.domestic) ?? null,
      },
      color_ids: [item.color1_id, item.color2_id].filter((id) => id !== null && id !== undefined),
      assigned_photos: assignedPhotos,
      measurement_length: item.measurement_length ?? null,
      measurement_width: item.measurement_width ?? null,
      item_attributes: (Array.isArray(item.item_attributes) ? item.item_attributes : [])
        .filter((a) => a && a.code)
        .map((a) => ({ code: a.code, ids: Array.isArray(a.ids) ? a.ids : [] })),
      manufacturer: item.manufacturer ?? null,
      manufacturer_labelling: item.manufacturer_labelling ?? null,
    };
    const model = item.model;
    if (model && model.metadata) {
      newItem.model = { metadata: model.metadata };
      if (model.metadata.collection_id === OTHER_MODEL_COLLECTION_ID && model.name) {
        newItem.model.suggestion = model.name;
      }
    }
    return { item: newItem, push_up: false, parcel: normalizeParcel(parcel), upload_session_id: uploadSessionId };
  }

  // Some privacy-hardened Firefox builds (resistFingerprinting: LibreWolf, Mullvad,
  // Tor Browser, …) hand back noise instead of the real canvas pixels. Re-encoding
  // there would upload garbage, so check once that a canvas reads back what was drawn.
  let canvasReliable = null;
  function canvasIsReliable() {
    if (canvasReliable === null) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 4;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'rgb(12, 34, 56)';
        ctx.fillRect(0, 0, 4, 4);
        const px = ctx.getImageData(0, 0, 4, 4).data;
        canvasReliable = true;
        for (let i = 0; i < px.length; i += 4) {
          if (px[i] !== 12 || px[i + 1] !== 34 || px[i + 2] !== 56 || px[i + 3] !== 255) canvasReliable = false;
        }
      } catch {
        canvasReliable = false;
      }
    }
    return canvasReliable;
  }

  // Re-encode like Vinted's own uploader does (canvas, max 1600px, JPEG 0.95),
  // which also strips metadata. Falls back to the original bytes when the canvas
  // can't be trusted or decoding fails.
  async function toUploadFile(blob, name) {
    if (canvasIsReliable()) {
      try {
        const bitmap = await createImageBitmap(blob);
        const scale = Math.min(1, MAX_PHOTO_SIDE / bitmap.width, MAX_PHOTO_SIDE / bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        if (bitmap.close) bitmap.close();
        const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
        if (jpeg) return new File([jpeg], name, { type: 'image/jpeg' });
      } catch {
        // fall through
      }
    }
    return new File([blob], name, { type: blob.type || 'image/jpeg' });
  }

  async function copyPhoto(photo, index, uploadSessionId) {
    const url = photo.full_size_url || photo.url;
    if (!url) throw new Error('no photo URL');
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    if (blob.type && !blob.type.startsWith('image/')) throw new Error(`unexpected ${blob.type}`);

    const form = new FormData();
    form.append('photo[type]', 'item');
    form.append('photo[file]', await toUploadFile(blob, `photo-${index + 1}.jpg`));
    form.append('photo[temp_uuid]', uploadSessionId);
    const data = await api('POST', '/photos', { body: form });
    const uploaded = data && data.photo ? data.photo : data;
    if (!uploaded || uploaded.id === null || uploaded.id === undefined) throw new Error('no photo id in response');
    // Orientation comes from the fresh upload, as in Vinted's own form: the
    // served image already looks the way the listing shows it.
    return {
      id: uploaded.id,
      orientation: uploaded.orientation || (uploaded.high_resolution && uploaded.high_resolution.orientation) || 0,
    };
  }

  // A JSON error with a Vinted error code means the server looked at the request
  // and refused it, so nothing was created; so does a rate limit or a bot check.
  // Anything else (network failure, 5xx, gateway page, odd response) leaves it
  // open whether the listing exists.
  function isClearRejection(err) {
    if (!(err instanceof ApiError)) return false;
    if (err.kind) return true;
    return err.status < 500 && !!err.data && typeof err.data.code === 'number';
  }

  let myUserId = null;
  async function currentUserId() {
    if (myUserId) return myUserId;
    const me = await api('GET', '/users/current');
    const id = me && me.user && me.user.id;
    if (!id) throw new Error('no user id');
    return (myUserId = id);
  }

  // Look through your newest items for the one that carries the given photos.
  // A listing created moments ago is on the first page. Returns its id, null
  // if it isn't there (yet), or throws if we can't tell.
  async function findCreatedCopy(photoIds) {
    const wanted = new Set(photoIds.map(String));
    const userId = await currentUserId();
    const data = await api('GET', `/wardrobe/${userId}/items?page=1&per_page=${WARDROBE_PAGE_SIZE}&order=newest_first`);
    const items = (data && Array.isArray(data.items) && data.items) || [];
    const hit = items.find((it) => it && (it.photos || []).some((p) => p && wanted.has(String(p.id))));
    return hit ? hit.id : null;
  }

  // Find one of your items in your wardrobe, as your profile lists it (active
  // items first), one page per second. Returns its entry, or null if it isn't
  // there or `cancelled()` turns true.
  async function findInWardrobe(itemId, cancelled) {
    const wanted = String(itemId);
    const userId = await currentUserId();
    for (let page = 1; page <= WARDROBE_MAX_PAGES; page++) {
      if (page > 1) await sleep(WARDROBE_PAGE_GAP_MS);
      if (cancelled()) return null;
      const data = await api('GET', `/wardrobe/${userId}/items?page=${page}&per_page=${WARDROBE_PAGE_SIZE}&order=relevance`);
      const items = (data && Array.isArray(data.items) && data.items) || [];
      const hit = items.find((it) => it && String(it.id) === wanted);
      if (hit) return hit;
      const totalPages = data && data.pagination && Number(data.pagination.total_pages);
      if (!items.length || (totalPages > 0 ? page >= totalPages : items.length < WARDROBE_PAGE_SIZE)) return null;
    }
    return null;
  }

  function unclearError(message) {
    const err = new Error(`${message}. ${T.errUnclear}`);
    err.unclear = true;
    return err;
  }

  // Before "Try again" creates anything: did the last, unclear attempt for this
  // item create a listing after all? Returns its id, or null to go ahead.
  async function earlierUnclearCopy(originalId, progress) {
    const photoIds = unclearAttempt(originalId);
    if (!photoIds) return null;
    progress(T.verifying);
    let found;
    try {
      found = await findCreatedCopy(photoIds);
    } catch (err) {
      throw unclearError(`${T.errCreate}: ${err.message}`);
    }
    setUnclearAttempt(originalId, null);
    return found;
  }

  async function createCopy({ item, parcel }, originalId, price, progress) {
    const photos = Array.isArray(item.photos) ? item.photos : [];
    if (!photos.length) throw new Error(T.errNoPhotos);
    const uploadSessionId = crypto.randomUUID();

    const assignedPhotos = [];
    for (let i = 0; i < photos.length; i++) {
      progress(T.copyingPhoto(i + 1, photos.length));
      if (i > 0) await sleep(STEP_PAUSE_MS);
      try {
        assignedPhotos.push(await copyPhoto(photos[i], i, uploadSessionId));
      } catch (err) {
        throw new Error(`${T.errPhoto(i + 1)}: ${err.message}`);
      }
    }

    progress(T.creating);
    await sleep(STEP_PAUSE_MS);
    let failure;
    try {
      const created = await api('POST', '/item_upload/items', {
        json: buildCreatePayload(item, parcel, assignedPhotos, uploadSessionId, price),
        headers: { 'X-Upload-Form': 'true' },
      });
      const newId = created && created.item && created.item.id;
      if (newId !== null && newId !== undefined) return newId;
      failure = new Error('no item id in response');
    } catch (err) {
      if (isClearRejection(err)) throw new Error(`${T.errCreate}: ${err.message}`);
      failure = err;
    }

    // Unclear outcome: the listing may exist even though we got no proper answer,
    // and it can take a moment to show up. Look a few times; if it still isn't
    // there, remember the photos so "Try again" looks once more first.
    progress(T.verifying);
    const photoIds = assignedPhotos.map((p) => p.id);
    for (const delay of VERIFY_DELAYS_MS) {
      await sleep(delay);
      let found;
      try {
        found = await findCreatedCopy(photoIds);
      } catch {
        break;
      }
      if (found !== null) return found;
    }
    setUnclearAttempt(originalId, photoIds);
    throw unclearError(`${T.errCreate}: ${failure.message}`);
  }

  // Delete or hide the original. Returns a warning text when that failed.
  async function handleOriginal(originalId, after, progress) {
    if (after !== 'delete' && after !== 'hide') return null;
    progress(after === 'delete' ? T.deleting : T.hiding);
    await sleep(STEP_PAUSE_MS);
    try {
      if (after === 'delete') await api('POST', `/items/${originalId}/delete`);
      else await api('PUT', `/items/${originalId}/is_hidden`, { json: { is_hidden: true } });
      return null;
    } catch (err) {
      return `${after === 'delete' ? T.warnDelete : T.warnHide} ${err.message}`;
    }
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------

  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

  const CSS = `
    :host { all: initial; }
    .root, .root * { box-sizing: border-box; }
    .root { font-family: ${FONT}; font-size: 14px; line-height: 1.45; color: #171717; }
    button, input { font-family: inherit; }
    .backdrop {
      position: fixed; inset: 0; z-index: 2147483001;
      display: flex; align-items: center; justify-content: center; padding: 16px;
      background: rgba(23, 23, 23, .5);
    }
    .backdrop[hidden] { display: none; }
    .dialog {
      width: min(440px, 100%); max-height: calc(100vh - 32px); overflow: auto;
      background: #fff; border-radius: 8px; padding: 20px;
      box-shadow: 0 12px 40px rgba(0, 0, 0, .3);
    }
    .dialog:focus { outline: none; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
    h2 { margin: 0; font-size: 18px; font-weight: 600; line-height: 1.3; }
    .x {
      width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: transparent;
      font-size: 22px; line-height: 1; color: #555; cursor: pointer;
    }
    .x:hover:not(:disabled) { background: #f2f2f2; }
    .summary { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; min-height: 64px; }
    .thumb { width: 64px; height: 64px; object-fit: cover; border-radius: 4px; background: #f2f2f2; flex: none; }
    .thumb:not([src]) { visibility: hidden; }
    .meta { min-width: 0; }
    .item-title {
      font-weight: 600; overflow: hidden; overflow-wrap: anywhere;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    }
    .item-sub { color: #666; font-size: 13px; }
    .field { display: block; margin: 0 0 14px; padding: 0; border: 0; min-width: 0; }
    .label { display: block; padding: 0; font-weight: 600; margin-bottom: 6px; }
    .price-wrap { display: flex; align-items: center; gap: 8px; }
    .price {
      width: 140px; padding: 8px 10px; border: 1px solid #ccc; border-radius: 4px;
      font-size: 14px; color: inherit; background: #fff;
    }
    .price:focus { outline: 2px solid #007782; outline-offset: 0; border-color: #007782; }
    .currency { color: #666; }
    .choices { display: flex; flex-wrap: wrap; gap: 6px 16px; }
    .choices label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    .choices input { accent-color: #007782; margin: 0; }
    .note { margin: 0 0 14px; color: #666; font-size: 13px; }
    .status, .hint { margin: 0 0 14px; font-size: 13px; overflow-wrap: anywhere; }
    .status:empty, .hint:empty { display: none; }
    .status.info { color: #333; }
    .status.error { color: #c0392b; }
    .status.success { color: #1a7f37; }
    .status.warning, .hint.warning { color: #9a6700; }
    .hint { color: #666; }
    .status a { color: #007782; font-weight: 600; }
    .spinner {
      display: inline-block; width: 12px; height: 12px; margin-right: 6px; vertical-align: -1px;
      border: 2px solid #007782; border-right-color: transparent; border-radius: 50%;
      animation: vr-spin .8s linear infinite;
    }
    @keyframes vr-spin { to { transform: rotate(360deg); } }
    .actions { display: flex; justify-content: flex-end; gap: 8px; }
    .btn {
      padding: 10px 16px; border: 1px solid #007782; border-radius: 4px;
      font-size: 14px; font-weight: 600; line-height: 1; cursor: pointer;
      font-variant-numeric: tabular-nums;
    }
    .btn.secondary { background: #fff; color: #007782; }
    .btn.primary { background: #007782; color: #fff; }
    .btn.primary:hover:not(:disabled) { background: #00656f; }
    .btn:disabled, .x:disabled, .price:disabled, .choices input:disabled { opacity: .5; cursor: default; }
    @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
  `;

  // The button on each item card of your own profile.
  // The Relist button on your pages: an outlined button that takes its font,
  // colour, height and corners from the Vinted button next to it, so it looks
  // like one of Vinted's own.
  const BUTTON_CSS = `
    :host { all: initial; display: block; min-width: 0; }
    :host([data-context="closet"]) { margin-top: 8px; }
    .btn {
      box-sizing: border-box; display: flex; align-items: center; justify-content: center; gap: 6px;
      width: 100%; min-width: 0; height: var(--vr-height, 32px); padding: 0 12px;
      border: 1px solid var(--vr-accent, #007782); border-radius: var(--vr-radius, 6px);
      background: transparent; color: var(--vr-accent, #007782); cursor: pointer;
      font: var(--vr-font, 400 13px/16px ${FONT}); white-space: nowrap;
    }
    .btn:hover { background: color-mix(in srgb, var(--vr-accent, #007782) 8%, transparent); }
    .btn:focus-visible { outline: 2px solid var(--vr-accent, #007782); outline-offset: 2px; }
    .btn svg { width: 1.15em; height: 1.15em; flex: none; }
    .btn span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .btn.done { border-color: transparent; }
    .btn.done svg { display: none; }
  `;

  const sheets = new Map();
  function adoptCss(shadow, css) {
    try {
      if (!sheets.has(css)) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        sheets.set(css, sheet);
      }
      shadow.adoptedStyleSheets = [sheets.get(css)];
    } catch {
      shadow.append(h('style', { text: css }));
    }
  }

  // DOM helpers. No innerHTML anywhere, so the UI keeps working even if Vinted
  // ever enables Trusted Types, and item data can never be parsed as markup.
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (value === true) el.setAttribute(key, '');
      else if (value !== false && value !== null && value !== undefined) el.setAttribute(key, value);
    }
    el.append(...children);
    return el;
  }

  function relistIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    const attrs = {
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
    };
    for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
    for (const d of ['M20 11a8 8 0 0 0-14.5-4.6L4 8', 'M4 3v5h5', 'M4 13a8 8 0 0 0 14.5 4.6L20 16', 'M20 21v-5h-5']) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  const ui = {};
  const state = {
    context: 'item', // where the dialog was opened: 'item' page or 'closet' (your profile)
    data: null, // { itemId, item, parcel } shown in the dialog
    busy: false, // a relist (or a retry of its last step) is running
    finished: false, // the new listing exists; the dialog no longer offers a full relist
    pendingAfter: null, // { originalId, after, newId } when deleting/hiding the original failed
    goLabel: '', // label of the main button when it is not counting down
    countdown: null, // interval of the cooldown countdown
    dialogSeq: 0, // bumps on every open/close, so a late item load can't touch a newer dialog
    readyAt: 0, // Enter/Space before this time is ignored (a second key press meant for the opener)
    warnedCopy: false, // the dialog showed that this item was relisted before
    opener: null, // the button that opened the dialog, focused again on close
    navTimer: null, // opening the new listing after a relist from its item page
  };

  function canOpenDialog() {
    return !state.busy && ui.backdrop.hidden;
  }

  function buildUi() {
    const host = document.createElement('vinted-relist');
    const shadow = host.attachShadow({ mode: 'open' });
    adoptCss(shadow, CSS);

    const radio = (value, text) =>
      h('label', null, h('input', { type: 'radio', name: 'after', value }), h('span', { text }));

    Object.assign(ui, {
      host,
      shadow,
      close: h('button', { class: 'x', type: 'button', 'aria-label': T.close, text: '×' }),
      thumb: h('img', { class: 'thumb', alt: '' }),
      itemTitle: h('div', { class: 'item-title' }),
      itemSub: h('div', { class: 'item-sub' }),
      price: h('input', { class: 'price', type: 'text', inputmode: 'decimal', autocomplete: 'off', id: 'vr-price' }),
      currency: h('span', { class: 'currency' }),
      status: h('div', { class: 'status', role: 'status', 'aria-live': 'polite' }),
      hint: h('p', { class: 'hint' }),
      cancel: h('button', { class: 'btn secondary', type: 'button', text: T.cancel }),
      go: h('button', { class: 'btn primary', type: 'submit', text: T.start }),
    });
    const choices = [radio('delete', T.afterDelete), radio('hide', T.afterHide), radio('keep', T.afterKeep)];
    ui.radios = choices.map((label) => label.querySelector('input'));

    ui.form = h(
      'form',
      { novalidate: true },
      h('div', { class: 'field' },
        h('label', { class: 'label', for: 'vr-price', text: T.price }),
        h('div', { class: 'price-wrap' }, ui.price, ui.currency)),
      h('fieldset', { class: 'field' },
        h('legend', { class: 'label', text: T.afterLabel }),
        h('div', { class: 'choices' }, ...choices)),
      h('p', { class: 'note', text: T.note }),
      ui.status,
      ui.hint,
      h('div', { class: 'actions' }, ui.cancel, ui.go)
    );
    ui.dialog = h(
      'div',
      { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'vr-title', tabindex: '-1' },
      h('div', { class: 'head' }, h('h2', { id: 'vr-title', text: T.title }), ui.close),
      h('div', { class: 'summary' }, ui.thumb, h('div', { class: 'meta' }, ui.itemTitle, ui.itemSub)),
      ui.form
    );
    ui.backdrop = h('div', { class: 'backdrop', hidden: true }, ui.dialog);
    shadow.append(h('div', { class: 'root' }, ui.backdrop));

    ui.close.addEventListener('click', () => closeDialog());
    ui.cancel.addEventListener('click', () => closeDialog());
    // Close on a click on the backdrop, but not when a text selection that
    // started inside the dialog ends outside it.
    let pressedOnBackdrop = false;
    ui.backdrop.addEventListener('mousedown', (e) => {
      pressedOnBackdrop = e.target === ui.backdrop;
    });
    ui.backdrop.addEventListener('click', (e) => {
      if (e.target === ui.backdrop && pressedOnBackdrop) closeDialog();
      pressedOnBackdrop = false;
    });
    ui.form.addEventListener('submit', (e) => {
      e.preventDefault();
      onSubmit();
    });
    // While the dialog is open: Escape closes it and Tab stays inside it,
    // wherever focus currently is.
    window.addEventListener(
      'keydown',
      (e) => {
        if (ui.backdrop.hidden) return;
        if (e.key === 'Escape') closeDialog();
        else if (e.key === 'Tab') keepFocusInDialog(e);
      },
      true
    );
    // Keep Vinted's own keyboard shortcuts from seeing keys typed in the dialog.
    // A held key, or one pressed right after the main button turned on (likely
    // a second press meant for the button that opened the dialog), does nothing.
    ui.dialog.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if ((e.key === 'Enter' || e.key === ' ') && (e.repeat || Date.now() < state.readyAt)) e.preventDefault();
    });
    ui.dialog.addEventListener('keyup', (e) => {
      if (e.key === ' ' && Date.now() < state.readyAt) e.preventDefault();
    });

    attachHost();
  }

  function attachHost() {
    if (!ui.host.isConnected) (document.body || document.documentElement).appendChild(ui.host);
  }

  function setStatus(kind, text, { spinner = false, linkId = null } = {}) {
    ui.status.className = `status ${kind || ''}`;
    ui.status.replaceChildren();
    if (!text) return;
    if (spinner) {
      const s = document.createElement('span');
      s.className = 'spinner';
      ui.status.append(s);
    }
    ui.status.append(document.createTextNode(text));
    if (linkId !== null) {
      const a = document.createElement('a');
      a.href = `/items/${linkId}`;
      a.textContent = T.openNew;
      ui.status.append(document.createTextNode(' '), a);
    }
  }

  function setHint(kind, text) {
    ui.hint.className = `hint ${kind || ''}`;
    ui.hint.textContent = text || '';
  }

  function setGoLabel(text) {
    state.goLabel = text;
    ui.go.textContent = text;
  }

  function setGoEnabled(enabled) {
    if (enabled && ui.go.disabled) state.readyAt = Date.now() + KEY_GUARD_MS;
    ui.go.disabled = !enabled;
  }

  function setControlsDisabled(disabled) {
    ui.price.disabled = disabled;
    for (const r of ui.radios) r.disabled = disabled;
    setGoEnabled(!disabled);
    ui.cancel.disabled = state.busy;
    ui.close.disabled = state.busy;
  }

  function keepFocusInDialog(e) {
    const anyChecked = ui.radios.some((r) => r.checked);
    const focusable = [...ui.dialog.querySelectorAll('button, input, a[href]')].filter(
      (el) => !el.disabled && el.getClientRects().length > 0 && !(el.type === 'radio' && anyChecked && !el.checked)
    );
    const active = ui.shadow.activeElement;
    e.preventDefault();
    if (!focusable.length) return ui.dialog.focus();
    let i = focusable.indexOf(active);
    if (i === -1) i = e.shiftKey ? 0 : -1;
    focusable[(i + (e.shiftKey ? -1 : 1) + focusable.length) % focusable.length].focus();
  }

  function formatPrice(amount, currency) {
    const n = Number(amount);
    if (!Number.isFinite(n)) return '';
    try {
      return new Intl.NumberFormat(getLocale() || undefined, { style: 'currency', currency }).format(n);
    } catch {
      return `${n} ${currency}`;
    }
  }

  // "12.0" -> "12", "12.5" -> "12,5" on a German page: what people type there.
  function displayAmount(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n)) return '';
    try {
      return n.toLocaleString(getLocale() || undefined, { useGrouping: false, maximumFractionDigits: 2 });
    } catch {
      return String(n);
    }
  }

  // 42 s, or 9:59 min for longer waits.
  function formatWait(ms) {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
  }

  function thumbnailUrl(photo) {
    if (!photo) return null;
    const thumbs = Array.isArray(photo.thumbnails) ? photo.thumbnails : [];
    const best = thumbs.find((t) => t.type === 'thumb150x210') || thumbs.find((t) => t.type === 'thumb310x430');
    return (best && best.url) || photo.url || null;
  }

  // Stored as a plain string (not JSON), as in version 1.0.
  function readAfterChoice() {
    try {
      const v = localStorage.getItem(AFTER_KEY);
      if (AFTER_OPTIONS.includes(v)) return v;
    } catch {
      // storage blocked
    }
    return 'delete';
  }

  function saveAfterChoice(v) {
    try {
      localStorage.setItem(AFTER_KEY, v);
    } catch {
      // storage blocked
    }
  }

  function stopCountdown() {
    if (state.countdown) clearInterval(state.countdown);
    state.countdown = null;
  }

  // Before a relist can start: the break between relists, the pause after a
  // rate limit, and a warning after many relists in one day.
  // When only the original's delete/hide is retried, just a rate-limit pause applies.
  function showPacing() {
    stopCountdown();
    const retrying = !!state.pendingAfter;
    const count = recentRelists().length;
    const busyDay = !retrying && count >= BUSY_DAY_COUNT ? T.busyDay(count) : '';
    const tick = () => {
      if (state.busy || !state.data || ui.backdrop.hidden || (state.finished && !retrying)) return stopCountdown();
      const wait = waitBeforeRelist({ pauseOnly: retrying });
      const waitText = wait.reason === 'paused' ? T.pausedHint : wait.reason === 'cooldown' ? T.cooldownHint : '';
      setHint(busyDay || wait.reason === 'paused' ? 'warning' : null, [waitText, busyDay].filter(Boolean).join(' '));
      if (wait.ms > 0) {
        setGoEnabled(false);
        ui.go.textContent = T.wait(formatWait(wait.ms));
        return;
      }
      stopCountdown();
      setGoEnabled(true);
      ui.go.textContent = state.goLabel;
    };
    tick();
    if (waitBeforeRelist({ pauseOnly: retrying }).ms > 0) state.countdown = setInterval(tick, 1000);
  }

  async function openDialog(itemId, context, opener = null) {
    const seq = ++state.dialogSeq;
    stopCountdown();
    Object.assign(state, { context, opener, data: null, finished: false, pendingAfter: null, warnedCopy: false });
    ui.thumb.removeAttribute('src');
    ui.itemTitle.textContent = '';
    ui.itemSub.textContent = '';
    ui.price.value = '';
    ui.currency.textContent = '';
    const after = readAfterChoice();
    for (const r of ui.radios) r.checked = r.value === after;
    setGoLabel(T.start);
    ui.go.hidden = false;
    ui.cancel.textContent = T.cancel;
    ui.backdrop.hidden = false;
    setControlsDisabled(true);
    setHint(null, '');
    setStatus('info', T.loading, { spinner: true });
    ui.dialog.focus();

    let data;
    let error = null;
    try {
      data = await loadEditableItem(itemId);
    } catch (err) {
      error = err;
    }
    if (seq !== state.dialogSeq) return; // closed, reopened or navigated away meanwhile
    if (error) {
      setStatus('error', `${T.errLoad}: ${error.message}`);
      ui.cancel.focus();
      return;
    }

    const item = data && data.item;
    if (!item) {
      setStatus('error', T.errLoad);
      ui.cancel.focus();
      return;
    }
    const photos = Array.isArray(item.photos) ? item.photos : [];
    // On your profile only relistable items get a button. On the item page,
    // check first: the edit data doesn't say whether it is sold or reserved.
    let wardrobeEntry = null;
    let statusError = null;
    if (context === 'item' && !item.is_draft && photos.length) {
      try {
        wardrobeEntry = await findInWardrobe(itemId, () => seq !== state.dialogSeq);
      } catch (err) {
        statusError = err;
      }
      if (seq !== state.dialogSeq) return;
    }
    state.data = { itemId, item, parcel: data.parcel || null };
    const currency = currencyOf(item);
    const thumb = thumbnailUrl(photos[0]);
    if (thumb) ui.thumb.src = thumb;
    ui.itemTitle.textContent = item.title || '';
    ui.itemSub.textContent = [T.photos(photos.length), formatPrice(amountOf(item.price), currency)]
      .filter(Boolean)
      .join(' · ');
    ui.price.value = displayAmount(amountOf(item.price));
    ui.currency.textContent = currency;

    if (item.is_draft) return setStatus('error', T.errDraft);
    if (!photos.length) return setStatus('error', T.errNoPhotos);
    if (context === 'item') {
      if (statusError) return setStatus('error', `${T.errStatus}: ${statusError.message}`);
      if (!wardrobeEntry) return setStatus('error', `${T.errStatus}.`);
      if (!canRelist(wardrobeEntry)) return setStatus('error', T.errNotForSale);
    }
    const earlierCopy = relistedAs(originalIdOf(state.data));
    state.warnedCopy = earlierCopy !== null;
    if (state.warnedCopy) setStatus('warning', T.alreadyRelisted, { linkId: earlierCopy });
    else setStatus(null, '');
    setControlsDisabled(false);
    showPacing();
    // After the "already relisted" warning, Enter must not go straight on.
    (state.warnedCopy ? ui.cancel : ui.go.disabled ? ui.price : ui.go).focus();
  }

  function closeDialog() {
    if (state.busy) return;
    state.dialogSeq++;
    stopCountdown();
    clearTimeout(state.navTimer);
    state.navTimer = null;
    ui.backdrop.hidden = true;
    state.data = null;
    state.pendingAfter = null;
    const opener = state.opener;
    state.opener = null;
    if (opener && opener.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
  }

  function originalIdOf(data) {
    return String(data.item.id ?? data.itemId);
  }

  // Returns the price to send: undefined = keep the original, null = invalid input.
  function readPriceInput(item) {
    const raw = ui.price.value.trim().replace(/\s/g, '').replace(',', '.');
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) return null;
    if (Number(raw) === Number(amountOf(item.price))) return undefined;
    return raw;
  }

  function preventUnload(e) {
    e.preventDefault();
    e.returnValue = '';
  }

  function setBusy(busy) {
    state.busy = busy;
    if (busy) {
      stopCountdown();
      setHint(null, '');
      setControlsDisabled(true);
      ui.dialog.focus(); // focus would otherwise drop to the page behind
      window.addEventListener('beforeunload', preventUnload);
    } else {
      window.removeEventListener('beforeunload', preventUnload);
    }
  }

  const showProgress = (msg) => setStatus('info', msg, { spinner: true });

  function onSubmit() {
    if (state.busy || !state.data || ui.go.disabled || ui.go.hidden) return;
    if (state.pendingAfter) retryOriginal();
    else if (!state.finished) startRelist();
  }

  async function startRelist() {
    const data = state.data; // keep a reference: nothing below may depend on the dialog staying as it is
    if (waitBeforeRelist().ms > 0) return showPacing(); // e.g. another tab relisted meanwhile
    const price = readPriceInput(data.item);
    if (price === null) {
      setStatus('error', T.errPrice);
      ui.price.focus();
      return;
    }
    const originalId = originalIdOf(data);
    // Relisted meanwhile, e.g. in another tab: say so once before going on.
    const earlierCopy = relistedAs(originalId);
    if (earlierCopy !== null && !state.warnedCopy) {
      state.warnedCopy = true;
      setStatus('warning', T.alreadyRelisted, { linkId: earlierCopy });
      state.readyAt = Date.now() + KEY_GUARD_MS;
      ui.cancel.focus();
      return;
    }
    const after = (ui.radios.find((r) => r.checked) || {}).value || 'delete';
    saveAfterChoice(after);

    setBusy(true);
    const stamp = noteRelist();
    let newId;
    try {
      newId = (await earlierUnclearCopy(originalId, showProgress)) ?? (await createCopy(data, originalId, price, showProgress));
    } catch (err) {
      settleRelist(stamp, err.unclear === true); // the break applies when a listing may exist
      setBusy(false);
      setControlsDisabled(false);
      setGoLabel(T.retry);
      setStatus('error', err.message);
      showPacing(); // after a rate limit, "Try again" waits too
      (ui.go.disabled ? ui.cancel : ui.go).focus();
      return;
    }
    settleRelist(stamp, true);
    rememberRelisted(originalId, newId);
    const warning = await handleOriginal(originalId, after, showProgress);
    setBusy(false);
    finish({ originalId, after, newId }, warning);
  }

  // The new listing exists; only deleting/hiding the original is retried here.
  async function retryOriginal() {
    const pending = state.pendingAfter;
    setBusy(true);
    const warning = await handleOriginal(pending.originalId, pending.after, showProgress);
    setBusy(false);
    finish(pending, warning);
  }

  function finish({ originalId, after, newId }, warning) {
    state.finished = true;
    markRelisted(originalId, warning ? 'keep' : after);
    setControlsDisabled(true);
    ui.cancel.textContent = T.close;
    if (warning) {
      state.pendingAfter = { originalId, after, newId };
      setGoLabel(after === 'delete' ? T.retryDelete : T.retryHide);
      setStatus('warning', warning, { linkId: newId });
      showPacing(); // after a rate limit, the retry waits for the pause
      (ui.go.disabled ? ui.cancel : ui.go).focus();
      return;
    }
    state.pendingAfter = null;
    ui.go.hidden = true; // nothing left to do
    if (state.context === 'closet') {
      setStatus('success', T.doneHere, { linkId: newId });
      ui.cancel.focus();
      return;
    }
    setStatus('success', T.done, { linkId: newId });
    ui.cancel.focus();
    state.navTimer = setTimeout(() => location.assign(`/items/${newId}`), 1200);
  }

  // ---------------------------------------------------------------------------
  // The Relist button, on your item page and on your profile
  // ---------------------------------------------------------------------------

  // The button looks like the Vinted button it sits next to (`look`).
  function pageButton(itemId, context, look) {
    const host = document.createElement('vinted-relist-button');
    host.dataset.itemId = itemId;
    host.dataset.context = context;
    try {
      const c = getComputedStyle(look);
      const accent = c.borderTopColor !== 'rgba(0, 0, 0, 0)' ? c.borderTopColor : c.backgroundColor;
      if (accent && accent !== 'rgba(0, 0, 0, 0)') host.style.setProperty('--vr-accent', accent);
      if (parseFloat(c.height) >= 24) host.style.setProperty('--vr-height', c.height);
      host.style.setProperty('--vr-radius', c.borderRadius);
      host.style.setProperty('--vr-font', `${c.fontStyle} ${c.fontWeight} ${c.fontSize}/${c.lineHeight} ${c.fontFamily}`);
    } catch {
      // keep the defaults
    }
    const shadow = host.attachShadow({ mode: 'open' });
    adoptCss(shadow, BUTTON_CSS);
    const label = h('span');
    const button = h('button', { class: 'btn', type: 'button' }, relistIcon(), label);
    host.setDone = (done) => {
      button.classList.toggle('done', done);
      label.textContent = done ? `✓ ${T.relisted}` : T.button;
      button.title = done ? T.alreadyRelisted : T.buttonTitle;
    };
    host.setDone(relistedAs(itemId) !== null);
    button.addEventListener('click', (e) => {
      e.preventDefault(); // on your profile the button sits inside the card's link area
      e.stopPropagation();
      if (canOpenDialog()) openDialog(itemId, context, button);
    });
    shadow.append(button);
    return host;
  }

  // After a relist: the button says so, and a deleted or hidden original fades
  // in your profile's grid (until the next reload shows the new listing).
  function markRelisted(originalId, after) {
    for (const host of document.querySelectorAll('vinted-relist-button')) {
      if (host.dataset.itemId === originalId && host.setDone) host.setDone(true);
    }
    if (after !== 'delete' && after !== 'hide') return;
    const card = document.querySelector(`[data-testid="product-item-id-${originalId}"]`);
    if (card) card.style.opacity = '0.45';
  }

  // Vinted's item and profile pages name what they show in their canonical link
  // (item pages also in og:url): 'items/123' or 'member/45'; null if neither.
  function pageShows() {
    const canonical = document.querySelector('link[rel="canonical"]');
    const ogUrl = document.querySelector('meta[property="og:url"]');
    for (const url of [canonical && canonical.href, ogUrl && ogUrl.content]) {
      if (!url) continue;
      let path;
      try {
        path = new URL(url, location.href).pathname;
      } catch {
        continue;
      }
      const item = ITEM_PATH_RE.exec(path);
      if (item) return `items/${item[1]}`;
      const member = MEMBER_PATH_RE.exec(path);
      if (member) return `member/${member[1]}`;
    }
    return null;
  }

  // After Back or Forward inside Vinted's app, the URL changes before the page
  // does: for a moment the old page, with its buttons, sits under the new URL.
  // Until the page names what the URL names, its buttons are not for that URL.
  function pageIsBehind(expected) {
    const shown = pageShows();
    return shown !== null && shown !== expected;
  }

  // Your own item page has Vinted's owner buttons (bump, hide, edit, delete);
  // other sellers' pages don't. Nothing is requested until you open the dialog.
  let itemPageId = null;

  function scanItemPage() {
    const controls = itemPageId && !pageIsBehind(`items/${itemPageId}`) ? document.querySelectorAll(OWNER_CONTROLS) : [];
    const anchor = controls.length ? document.querySelector(EDIT_BUTTON) || controls[controls.length - 1] : null;
    // Our button belongs right after the owner buttons of the item in the URL.
    // Any other goes, e.g. one left behind when the owner buttons disappeared.
    const next = anchor && anchor.nextElementSibling;
    const keep = next && next.localName === 'vinted-relist-button' && next.dataset.itemId === itemPageId ? next : null;
    for (const host of document.querySelectorAll('vinted-relist-button[data-context="item"]')) {
      if (host !== keep) host.remove();
    }
    if (anchor && !keep) anchor.after(pageButton(itemPageId, 'item', document.querySelector(EDIT_BUTTON) || anchor));
  }

  // ---------------------------------------------------------------------------
  // Your own profile: a button on each item card
  // ---------------------------------------------------------------------------

  // Item cards carry a bump button only on your own profile, so other people's
  // profiles cost no request. On yours, one wardrobe request per 96 items tells
  // which items can be relisted (not sold, reserved or a draft).
  const closet = { userId: null, seq: 0, known: new Map(), nextPage: 1, done: false, loading: false, nextAt: 0, misses: 0 };

  function setCloset(userId) {
    if (closet.userId === userId) return;
    closet.seq++;
    Object.assign(closet, { userId, known: new Map(), nextPage: 1, done: false, loading: false, nextAt: 0, misses: 0 });
  }

  function canRelist(it) {
    return it.can_edit === true && !it.is_closed && !it.is_reserved && !it.is_draft && !it.is_processing;
  }

  // Loads the next wardrobe page, at most one per second. Gives up after a few
  // pages that don't contain any of the cards we look for (e.g. cards left over
  // from another page), and after any error.
  async function loadClosetPage(wantedIds) {
    if (closet.loading || closet.done || !closet.userId || Date.now() < closet.nextAt) return;
    const seq = closet.seq;
    const page = closet.nextPage;
    closet.loading = true;
    try {
      const data = await api('GET', `/wardrobe/${closet.userId}/items?page=${page}&per_page=${WARDROBE_PAGE_SIZE}&order=relevance`);
      if (seq !== closet.seq) return;
      const items = (data && Array.isArray(data.items) && data.items) || [];
      for (const it of items) if (it && it.id !== undefined) closet.known.set(String(it.id), canRelist(it));
      closet.misses = wantedIds.some((id) => closet.known.has(id)) ? 0 : closet.misses + 1;
      const totalPages = data && data.pagination && Number(data.pagination.total_pages);
      closet.nextPage = page + 1;
      closet.done =
        !items.length ||
        (totalPages > 0 ? page >= totalPages : items.length < WARDROBE_PAGE_SIZE) ||
        page >= WARDROBE_MAX_PAGES ||
        closet.misses >= WARDROBE_MAX_MISSES;
    } catch {
      if (seq === closet.seq) closet.done = true; // don't keep asking
    } finally {
      if (seq === closet.seq) {
        closet.loading = false;
        closet.nextAt = Date.now() + WARDROBE_PAGE_GAP_MS;
        scanCloset();
      }
    }
  }

  function scanCloset() {
    // While your profile still shows under another member's URL, its cards
    // would make us ask for that member's items: wait for the page to change.
    if (!closet.userId || pageIsBehind(`member/${closet.userId}`)) return;
    const unknown = [];
    for (const bump of document.querySelectorAll(BUMP_BUTTON)) {
      const footer = bump.closest('[data-testid$="--footer"]');
      const match = footer && CARD_FOOTER_RE.exec(footer.getAttribute('data-testid') || '');
      if (!match) continue;
      const itemId = match[1];
      // The page may reuse a card for another item: the button must follow.
      const existing = footer.querySelector('vinted-relist-button');
      if (existing && existing.dataset.itemId === itemId) continue;
      if (existing) existing.remove();
      const relistable = closet.known.get(itemId);
      if (relistable === undefined) unknown.push(itemId);
      else if (relistable) footer.append(pageButton(itemId, 'closet', bump));
    }
    if (unknown.length) loadClosetPage(unknown);
  }

  let scanQueued = false;
  function queueScan() {
    if ((!closet.userId && !itemPageId) || scanQueued) return;
    scanQueued = true;
    setTimeout(() => {
      scanQueued = false;
      scanItemPage();
      scanCloset();
    }, 150);
  }

  // ---------------------------------------------------------------------------
  // Page tracking (Vinted is a single-page app, so watch the URL)
  // ---------------------------------------------------------------------------

  let lastPath = null;

  function onRoute() {
    attachHost();
    const path = location.pathname;
    if (path === lastPath) return;
    lastPath = path;

    if (!state.busy && !ui.backdrop.hidden) closeDialog();
    const member = MEMBER_PATH_RE.exec(path);
    setCloset(member ? member[1] : null);
    const item = ITEM_PATH_RE.exec(path);
    itemPageId = item ? item[1] : null;
  }

  function tick() {
    onRoute();
    scanItemPage();
    scanCloset();
  }

  buildUi();
  tick();
  setInterval(tick, 700);
  window.addEventListener('popstate', tick);
  new MutationObserver(queueScan).observe(document.documentElement, { childList: true, subtree: true });

  // Small console helper for troubleshooting: shows what would be sent,
  // without uploading or changing anything.
  Object.defineProperty(window, '__vintedRelist', {
    value: Object.freeze({
      version: VERSION,
      async preview(itemId) {
        const { item, parcel } = await loadEditableItem(itemId);
        const photos = (item.photos || []).map((_, i) => ({ id: `<new photo ${i + 1}>`, orientation: 0 }));
        return buildCreatePayload(item, parcel, photos, '<upload session id>');
      },
      pacing() {
        const wait = waitBeforeRelist();
        return { relistsLast24h: recentRelists().length, waitMs: wait.ms, reason: wait.reason };
      },
    }),
  });
})();
