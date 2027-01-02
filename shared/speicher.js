// ============================================================
// Datenspeicher der Cortasiell-App: JSON-Dateien auf Nextcloud.
//
// Ersetzt Firebase/Firestore. Alle Daten liegen in einem einzigen,
// offen freigegebenen Nextcloud-Ordner (cortasiell_app/) als flache
// JSON-Dateien – eine pro Bereich. Damit landen sie über den
// Nextcloud-Client auch im TimeMachine-Backup und lassen sich zur Not
// mit jedem Texteditor reparieren.
//
// Aufbau (bewusst gleich wie in der buero-app, siehe dort
// shared/common.js und pendenzen/app.js):
//
// - Der Browser spricht nicht direkt mit Nextcloud, sondern mit einem
//   kleinen Proxy, der die fehlenden CORS-Header ergänzt. In der
//   Produktion ist das der bestehende Cloudflare-Worker, lokal der
//   Proxy aus werkzeuge/lokaler-proxy.py.
// - Anmeldung an einem gemeinsamen Nextcloud-Benutzer ("gast"), der
//   nur den Datenordner sieht. Das Passwort wird einmal pro Gerät
//   eingegeben und steht nie im Code - so liegt nichts Geheimes im
//   öffentlichen Repo, und ein Passwortwechsel in Nextcloud sperrt
//   sofort alle aus.
// - Gleichzeitiges Bearbeiten: vor jedem Schreiben wird der Serverstand
//   geholt und pro Eintrag (per id) gemergt, der neuere updatedAt
//   gewinnt. Gelöscht wird per Grabstein (_geloescht: true), nicht durch
//   Entfernen – sonst würde ein Gerät mit altem Stand den Eintrag beim
//   nächsten Abgleich wieder zurückschreiben.
// - Ohne eingetragenen Token läuft alles im DEMOMODUS gegen
//   demo/seed.json und den localStorage dieses Browsers.
//
// Was damit wegfällt: Firestore-Regeln, die Firebase-Konsole und der
// ganze Echtzeit-Apparat. Was man dafür in Kauf nimmt: Änderungen
// anderer erscheinen nicht sofort, sondern beim nächsten Abgleich
// (siehe ABGLEICH_INTERVALL).
// ============================================================

// Zwei Wege führen zu denselben Daten - umschaltbar mit ZUGANGSART:
//
// "freigabe"  Ein Freigabelink auf den Datenordner, mit Passwort. Der
//             Token darf im Code stehen (er allein nützt nichts), das
//             Passwort wird einmal pro Gerät eingegeben. Braucht keine
//             Admin-Rechte und kennt keine Zwei-Faktor-Anmeldung -
//             Freigabelinks sind davon nicht betroffen.
//
// "benutzer"  Anmeldung an einem gemeinsamen Nextcloud-Konto (z.B.
//             "gast"), dem der Ordner freigegeben ist. Erlaubt ein
//             Speicherkontingent, verlangt aber ein Konto ohne
//             Zwei-Faktor-Anmeldung: ist sie für das Konto aktiv,
//             sperrt Nextcloud das Kontopasswort für WebDAV und es
//             braucht ein App-Passwort.
//
// In beiden Fällen gilt: das Passwort steht NICHT im Code, sondern nur
// im localStorage des jeweiligen Geräts (siehe shared/zugang.js). Damit
// liegt nichts Geheimes im öffentlichen Repo, und der Zugang lässt sich
// jederzeit widerrufen, indem das Passwort geändert wird.
//
// Warum hier "freigabe" steht: Diese Nextcloud läuft als Managed
// Nextcloud bei hosting.de. Dort gibt es keinen Nextcloud-Admin und
// kein occ, und die Zwei-Faktor-Anmeldung ist global erzwungen, ohne
// Ausnahme für einzelne Benutzer oder Gruppen - das bleibt bewusst so.
// Ein gemeinsames Konto wie "gast" wäre damit unbrauchbar, weil
// Nextcloud bei aktiver 2FA das Kontopasswort für WebDAV sperrt.
// Freigabelinks sind von der 2FA nicht betroffen. "benutzer" bleibt
// trotzdem im Code, falls die App je auf einer anderen Nextcloud läuft.
const ZUGANGSART = "freigabe";

// Liegen die JSON-Dateien nicht unmittelbar im freigegebenen Ordner,
// sondern in einem Unterordner darin, hier dessen Name (z.B.
// "cortasiell_app"). Leer = direkt im freigegebenen Ordner.
const FREIGABE_UNTERORDNER = "";

const FREIGABE_TOKEN = "https://231121p3noy7vr3b2no.nextcloud.hosting.zone/s/CfygGyPDgptWnB9"; // Teil nach /s/ im Freigabelink
const BENUTZER = "gast";   // nur bei ZUGANGSART "benutzer"
const DATEN_ORDNER = "cortasiell_app";

const PROXY_PRODUKTIV = "https://cortasiell-proxy.haldejonas.workers.dev";
const PROXY_PORT = 8787; // siehe werkzeuge/lokaler-proxy.py

const CACHE_PRAEFIX = "cortasiell_cache_";
const DEMO_PRAEFIX = "cortasiell_demo_";
const ZUGANG_SCHLUESSEL = "cortasiell_zugang";

const ABGLEICH_INTERVALL = 30000; // ms, nur solange der Tab sichtbar ist
const GRABSTEIN_TAGE = 30;

const DEMO_SEED_URL = new URL("../demo/seed.json", import.meta.url).href;

// ------------------------------------------------------------
// Zugang
// ------------------------------------------------------------

// Entwicklung heisst: localhost - oder eine Adresse im Heimnetz, damit
// sich die App auch vom Telefon aus gegen den Rechner testen laesst.
export function istLokal() {

    const h = location.hostname;

    return h === "localhost"
        || h === "127.0.0.1"
        || /^192\.168\./.test(h)
        || /^10\./.test(h)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(h);

}

function proxyBasis() {
    return istLokal() ? `http://${location.hostname}:${PROXY_PORT}` : PROXY_PRODUKTIV;
}

// Einmal angemeldet, gilt der Zugang für alle Module: localStorage gilt
// pro Herkunft, nicht pro Unterordner.
export function istFreigabe() {
    return ZUGANGSART === "freigabe";
}

// Nimmt den Token auch dann an, wenn der ganze Freigabelink eingefügt
// wurde, und entfernt Leerzeichen oder Zeilenumbrüche aus dem Kopieren -
// die machten den Aufruf sonst ungültig ("URL can't contain control
// characters") und endeten in einem nichtssagenden Status 502.
function tokenBereinigen(roh) {

    const text = String(roh || "").trim();
    const nachSchraegstrich = text.split("/s/").pop();

    return nachSchraegstrich.split(/[?#\s]/)[0].replace(/\/+$/, "");

}

// Bei einer Freigabe ist der Token der Benutzername - so erwartet es
// Nextcloud bei Basic Auth auf public.php/dav.
export function benutzername() {
    return istFreigabe() ? tokenBereinigen(FREIGABE_TOKEN) : (gespeicherterZugang().benutzer || BENUTZER);
}

// Pfad zum Datenordner bzw. zu einer Datei darin.
function datenPfad(benutzer, dateiname = "") {

    const unterordner = FREIGABE_UNTERORDNER.trim().replace(/^\/+|\/+$/g, "");

    return istFreigabe()
        ? `public.php/dav/files/${benutzer}/${unterordner ? unterordner + "/" : ""}${dateiname}`
        : `remote.php/dav/files/${benutzer}/${DATEN_ORDNER}/${dateiname}`;

}

function gespeicherterZugang() {

    try {
        return JSON.parse(localStorage.getItem(ZUGANG_SCHLUESSEL) || "{}");
    } catch (fehler) {
        return {};
    }

}

export function zugangSpeichern(benutzer, passwort) {

    cachesLeeren();

    localStorage.setItem(ZUGANG_SCHLUESSEL, JSON.stringify({
        benutzer: String(benutzer || BENUTZER).trim() || BENUTZER,
        passwort: String(passwort || "")
    }));

}

export function zugangLoeschen() {
    cachesLeeren();
    localStorage.removeItem(ZUGANG_SCHLUESSEL);
}

// Beim Wechsel zwischen Demo- und Echtbetrieb (in beide Richtungen) muss
// der Zwischenspeicher weg. Sonst gälten die Beispieldaten beim ersten
// Abgleich als "nur lokal bekannte Einträge" - und der Abgleich würde
// sie pflichtbewusst in die echte Nextcloud hochladen.
function cachesLeeren() {

    Object.keys(localStorage)
        .filter(schluessel => schluessel.startsWith(CACHE_PRAEFIX))
        .forEach(schluessel => localStorage.removeItem(schluessel));

}

// Ohne hinterlegtes Passwort läuft alles gegen die Beispieldaten - so
// lässt sich jedes Modul ansehen, ohne angemeldet zu sein.
export function istDemo() {
    return !gespeicherterZugang().passwort;
}

// ------------------------------------------------------------
// Demomodus
// ------------------------------------------------------------

let demoSeed = null;

async function demoSeedLaden() {

    if (!demoSeed) {

        demoSeed = fetch(DEMO_SEED_URL, { cache: "no-cache" })
            .then(r => (r.ok ? r.json() : {}))
            .then(relativeDatenAufloesen)
            .catch(fehler => {
                console.warn("Demodaten konnten nicht geladen werden:", fehler);
                return {};
            });

    }

    return demoSeed;

}

// Damit die Demodaten nicht veralten, stehen Datumsangaben im Seed
// relativ zu heute: "@0" ist heute, "@+3" in drei Tagen, "@-2" vorgestern.
function relativeDatenAufloesen(wert) {

    if (typeof wert === "string") {

        const treffer = /^@([+-]?\d+)$/.exec(wert);

        if (!treffer) {
            return wert;
        }

        const d = new Date();
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() + Number(treffer[1]));

        const pad = n => String(n).padStart(2, "0");

        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    }

    if (Array.isArray(wert)) {
        return wert.map(relativeDatenAufloesen);
    }

    if (wert && typeof wert === "object") {
        return Object.fromEntries(Object.entries(wert).map(([k, v]) => [k, relativeDatenAufloesen(v)]));
    }

    return wert;

}

async function demoLesen(dateiname) {

    const eigen = localStorage.getItem(DEMO_PRAEFIX + dateiname);

    if (eigen !== null) {
        return JSON.parse(eigen);
    }

    const seed = await demoSeedLaden();

    return seed[dateiname] ?? null;

}

function demoSchreiben(dateiname, inhalt) {
    localStorage.setItem(DEMO_PRAEFIX + dateiname, JSON.stringify(inhalt));
}

// ------------------------------------------------------------
// WebDAV über den Proxy
// ------------------------------------------------------------

function davUrl(dateiname) {
    return `${proxyBasis()}?path=${encodeURIComponent(datenPfad(benutzername(), dateiname))}`;
}

// btoa() kennt nur Latin-1 und wirft bei einem Passwort mit Umlaut.
// Basic Auth überträgt UTF-8-Bytes, also erst kodieren, dann base64.
function basicKopf(benutzer, passwort) {

    const bytes = new TextEncoder().encode(`${benutzer}:${passwort}`);
    let roh = "";

    bytes.forEach(b => { roh += String.fromCharCode(b); });

    return "Basic " + btoa(roh);

}

function kopfzeilen(zusatz = {}) {

    const zugang = gespeicherterZugang();

    return {
        Authorization: basicKopf(zugang.benutzer || BENUTZER, zugang.passwort || ""),
        ...zusatz
    };

}

// Prüft Zugangsdaten, ohne sie zu speichern. Bewusst mit PROPFIND auf
// den Ordner: ein GET auf dieselbe Adresse beantwortet Nextcloud im
// Fehlerfall mit der HTML-Anmeldeseite, PROPFIND dagegen mit einer
// sprechenden WebDAV-Fehlermeldung (z.B. "password login forbidden",
// wenn die Zwei-Faktor-Anmeldung das Kontopasswort sperrt).
//
// Gibt { art, status } zurück - die Oberfläche kann damit sagen, woran
// es liegt, statt pauschal "nicht erreichbar" zu melden.
export async function zugangPruefen(benutzer, passwort) {

    const pfad = datenPfad(benutzer);

    let antwort;

    try {

        antwort = await fetch(`${proxyBasis()}?path=${encodeURIComponent(pfad)}`, {
            method: "PROPFIND",
            headers: { Authorization: basicKopf(benutzer, passwort), Depth: "0" },
            cache: "no-store"
        });

    } catch (fehler) {

        // Kam gar keine Antwort: Proxy aus, falsche Adresse, kein Netz.
        console.warn("Zugang: keine Verbindung:", fehler);
        return { art: "netz" };

    }

    if (antwort.ok || antwort.status === 207) {
        return { art: "ok" };
    }

    if (antwort.status === 401 || antwort.status === 403) {

        // Ist für den Benutzer die Zwei-Faktor-Anmeldung aktiv, sperrt
        // Nextcloud das Kontopasswort für WebDAV und nennt das im
        // Antworttext ausdrücklich - dann hilft nur ein App-Passwort.
        const text = await antwort.text().catch(() => "");

        if (text.includes("PasswordLoginForbidden") || text.includes("password login forbidden")) {
            return { art: "app-passwort", status: antwort.status };
        }

        return { art: "falsch", status: antwort.status };

    }

    if (antwort.status === 404) {
        return { art: "kein-ordner", status: 404 };
    }

    // Unerwarteter Status: den Anfang der Antwort mitgeben, dort steht
    // in der Regel der eigentliche Grund (der lokale Proxy legt bei
    // Status 502 die Fehlermeldung hinein).
    const text = await antwort.text().catch(() => "");

    // Nur bei einer echten HTML-Seite die Tags entfernen. urllib verpackt
    // seine Meldungen in spitze Klammern ("<urlopen error ...>") - die
    // dürfen nicht als Tags wegfallen, sonst bleibt nichts Nützliches.
    const istHtml = /^\s*<(!doctype|html)/i.test(text);

    return {
        art: "status",
        status: antwort.status,
        grund: (istHtml ? text.replace(/<[^>]*>/g, " ") : text)
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 200)
    };

}

// Letzte Serverantwort beim Lesen - rein zur Fehlersuche, wird in der
// Statuszeile angezeigt. Ohne das bleibt "leer" mehrdeutig: Datei nicht
// da, Zugriff verweigert und leere Antwort sehen von aussen gleich aus.
let letzterLesestatus = "";

export function lesestatus() {
    return letzterLesestatus;
}

async function dateiLesen(dateiname) {

    if (istDemo()) {
        return demoLesen(dateiname);
    }

    const antwort = await fetch(davUrl(dateiname), { method: "GET", headers: kopfzeilen() });

    letzterLesestatus = `GET ${antwort.status}`;

    if (antwort.status === 404) {
        return null;
    }

    if (antwort.status === 401 || antwort.status === 403) {
        throw new Error("ANMELDUNG");
    }

    if (!antwort.ok) {
        throw new Error(`Lesen fehlgeschlagen (${antwort.status})`);
    }

    const text = await antwort.text();

    letzterLesestatus = `GET ${antwort.status}, ${text.length} Zeichen`;

    if (!text.trim()) {
        return null;
    }

    let inhalt;

    try {
        inhalt = JSON.parse(text);
    } catch (fehler) {
        letzterLesestatus = `GET ${antwort.status}, kein JSON: ${text.slice(0, 60).replace(/\s+/g, " ")}`;
        throw new Error("KEIN_JSON");
    }

    // Die App erwartet eine Liste. Ein Objekt mit IDs als Schlüsseln ist
    // der rohe Firestore-Export (_export/), nicht die umgewandelte Datei
    // (_nextcloud/). Das darf nicht als "leer" durchgehen - sonst wird
    // beim nächsten Speichern die Datei mit einer fast leeren Liste
    // überschrieben.
    if (!Array.isArray(inhalt)) {
        letzterLesestatus = `GET ${antwort.status}, ${text.length} Zeichen, aber keine Liste (beginnt mit "${text.trim().charAt(0)}")`;
        throw new Error("FORMAT");
    }

    return inhalt;

}

async function dateiSchreiben(dateiname, inhalt) {

    if (istDemo()) {
        demoSchreiben(dateiname, inhalt);
        return;
    }

    const antwort = await fetch(davUrl(dateiname), {
        method: "PUT",
        headers: kopfzeilen({ "Content-Type": "application/json" }),
        body: JSON.stringify(inhalt, null, 2)
    });

    if (antwort.status === 401 || antwort.status === 403) {
        throw new Error("ANMELDUNG");
    }

    if (!antwort.ok) {
        throw new Error(`Speichern fehlgeschlagen (${antwort.status})`);
    }

}

// ------------------------------------------------------------
// Anhänge (Dateien statt JSON)
//
// Dateien liegen im selben freigegebenen Ordner wie die JSON-Dateien,
// in einem Unterordner je Bereich und Eintrag:
//
//     anhaenge/<eintragId>/<dateiname>
//
// Der oberste Ordner ist wählbar: Projekt-Anhänge liegen in
// "anhaenge", die 3D-Modelle (projekte/modelle/) in "modelle". So
// bleibt in Nextcloud auf einen Blick erkennbar, was was ist.
//
// Damit wandern sie über den Nextcloud-Client ins TimeMachine-Backup,
// genau wie die Daten selbst. Gelesen wird mit denselben Zugangsdaten
// wie alles andere - ein Anhang ist also nur für Angemeldete sichtbar
// und hat keine öffentliche Adresse.
// ------------------------------------------------------------

const ANHANG_ORDNER = "anhaenge";

// Dateinamen für WebDAV entschärfen: Umlaute übersetzen, alles andere
// ausser Buchstaben, Ziffern, Punkt, Strich und Unterstrich zu "_".
// Spart Ärger mit Proxy, URL-Kodierung und fremden Dateisystemen.
export function dateinameBereinigen(roh) {

    const name = String(roh || "datei")
        .replace(/ß/g, "ss")
        .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
        .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^[._]+/, "")
        .slice(-120);

    return name || "datei";

}

export function anhangPfad(eintragId, dateiName, ordner = ANHANG_ORDNER) {
    return `${ordner}/${eintragId}/${dateinameBereinigen(dateiName)}`;
}

function demoBremse() {

    if (istDemo()) {
        throw new Error("ANMELDUNG");
    }

}

// Was in einem Ordner liegt - Name, Pfad, Grösse, Änderungsdatum.
//
// Bewusst OHNE Anfragekörper: ein PROPFIND ohne Körper bedeutet
// "allprop", und Nextcloud antwortet dann mit allem, was wir brauchen.
// Das erspart die Frage, ob beide Proxys (der lokale und der
// Cloudflare-Worker) den Körper einer PROPFIND-Anfrage durchreichen -
// der Depth-Kopf allein genügt, und den reichen beide durch.
//
// Ein noch nicht angelegter Ordner ist kein Fehler, sondern leer.
export async function ordnerListe(ordner) {

    if (istDemo()) {
        return [];
    }

    const antwort = await fetch(davUrl(ordner), {
        method: "PROPFIND",
        headers: kopfzeilen({ Depth: "1" }),
        cache: "no-store"
    });

    if (antwort.status === 404) {
        return [];
    }

    if (antwort.status === 401 || antwort.status === 403) {
        throw new Error("ANMELDUNG");
    }

    if (antwort.status !== 207 && !antwort.ok) {
        throw new Error(`Ordner "${ordner}" konnte nicht gelesen werden (${antwort.status})`);
    }

    const baum = new DOMParser().parseFromString(await antwort.text(), "application/xml");

    if (baum.getElementsByTagName("parsererror").length > 0) {
        throw new Error("Die Antwort der Nextcloud war kein verständliches XML");
    }

    // Über den Namensraum statt über das Präfix suchen: ob der Server
    // "d:response" oder "D:response" schreibt, ist ihm überlassen.
    const DAV = "DAV:";

    // Der Ordner beschreibt in der Antwort auch sich selbst - diesen
    // Eintrag erkennen wir am Pfad und lassen ihn weg.
    const eigenerPfad = "/" + datenPfad(benutzername(), ordner).replace(/\/+$/, "");

    const eintraege = [];

    for (const knoten of baum.getElementsByTagNameNS(DAV, "response")) {

        const roh = knoten.getElementsByTagNameNS(DAV, "href")[0]?.textContent || "";
        const href = decodeURIComponent(roh).replace(/\/+$/, "");

        if (!href || href === eigenerPfad) {
            continue;
        }

        const name = href.split("/").pop();

        if (!name) {
            continue;
        }

        const istOrdner = knoten.getElementsByTagNameNS(DAV, "collection").length > 0;
        const groesse = knoten.getElementsByTagNameNS(DAV, "getcontentlength")[0]?.textContent;
        const geaendert = knoten.getElementsByTagNameNS(DAV, "getlastmodified")[0]?.textContent;

        eintraege.push({
            name,
            pfad: `${ordner}/${name}`,
            istOrdner,
            groesse: Number(groesse || 0),
            geaendertAm: geaendert ? new Date(geaendert).toISOString() : ""
        });

    }

    return eintraege;

}

// Legt einen Ordner an. Schon vorhanden (405) ist kein Fehler.
async function ordnerAnlegen(pfad) {

    const antwort = await fetch(davUrl(pfad), { method: "MKCOL", headers: kopfzeilen() });

    if (antwort.status === 401 || antwort.status === 403) {
        throw new Error("ANMELDUNG");
    }

    if (!antwort.ok && antwort.status !== 405) {
        throw new Error(`Ordner "${pfad}" konnte nicht angelegt werden (${antwort.status})`);
    }

}

// Eine Datei per PUT hochladen und dabei den Fortschritt melden.
//
// Hier steht bewusst XMLHttpRequest statt fetch: fetch() meldet nur
// den Empfang, nicht das Senden. Einen Fortschritt beim Hochladen gibt
// es damit nicht (dafür bräuchte es einen Strom als Körper, den heute
// weder Safari noch Firefox mitmachen) - xhr.upload.progress dagegen
// seit jeher. Bei einem 80-MB-Modell ist das der Unterschied zwischen
// einer Prozentzahl und zwei Minuten Stille.
function davSenden(pfad, datei, beiFortschritt) {

    return new Promise((fertig, scheitern) => {

        const anfrage = new XMLHttpRequest();

        anfrage.open("PUT", davUrl(pfad));

        // setRequestHeader geht erst nach open().
        Object.entries(kopfzeilen({ "Content-Type": datei.type || "application/octet-stream" }))
            .forEach(([name, wert]) => anfrage.setRequestHeader(name, wert));

        if (beiFortschritt) {

            anfrage.upload.addEventListener("progress", ereignis => {
                beiFortschritt(ereignis.loaded, ereignis.lengthComputable ? ereignis.total : 0);
            });

        }

        anfrage.addEventListener("load", () => {

            if (anfrage.status === 401 || anfrage.status === 403) {
                scheitern(new Error("ANMELDUNG"));
                return;
            }

            if (anfrage.status < 200 || anfrage.status >= 300) {
                scheitern(new Error(`Hochladen fehlgeschlagen (${anfrage.status})`));
                return;
            }

            fertig();

        });

        // Hier landet auch ein abgewiesener CORS-Vorabflug - einen
        // Status gibt es dann nicht, nur "irgendwas ging schief".
        anfrage.addEventListener("error", () => {
            scheitern(new Error("Hochladen fehlgeschlagen (keine Verbindung zum Proxy)"));
        });

        anfrage.addEventListener("abort", () => {
            scheitern(new Error("Hochladen abgebrochen"));
        });

        anfrage.send(datei);

    });

}

// Legt eine Datei an einem frei gewählten Pfad im Datenordner ab und
// erzeugt dabei die nötigen Ordner. beiFortschritt(gesendet, gesamt)
// ist optional, siehe davSenden.
export async function dateiAblegen(pfad, datei, beiFortschritt) {

    demoBremse();

    // Jede Ebene oberhalb der Datei anlegen; schon vorhandene sind
    // kein Fehler (MKCOL antwortet dann mit 405).
    const teile = pfad.split("/").slice(0, -1);

    for (let i = 1; i <= teile.length; i += 1) {
        await ordnerAnlegen(teile.slice(0, i).join("/"));
    }

    await davSenden(pfad, datei, beiFortschritt);

    return pfad;

}

// Lädt eine Datei in den Unterordner eines Eintrags hoch und gibt ihren
// Pfad im Datenordner zurück.
export async function anhangHochladen(eintragId, datei, ordner = ANHANG_ORDNER, beiFortschritt) {

    const pfad = anhangPfad(eintragId, datei.name, ordner);

    await dateiAblegen(pfad, datei, beiFortschritt);

    return { pfad, name: dateinameBereinigen(datei.name) };

}

/**
 * Holt eine Datei als ArrayBuffer und meldet dabei den Fortschritt.
 *
 * Gegenüber anhangHolen() spart das zwei vollständige Kopien: dort
 * sammeln sich erst die Pakete in einer Liste, daraus wird ein Blob,
 * und blob.arrayBuffer() legt nochmals alles neu an. Bei einem
 * 320-MB-Modell lagen so drei Kopien gleichzeitig im Speicher - auf
 * dem iPhone genug, damit Safari den Tab abräumt und die Seite von
 * vorne zu laden beginnt.
 *
 * Hier wird einmal in der bekannten Endgrösse angelegt und jedes Paket
 * an seine Stelle geschrieben. Nennt der Server keine Länge, bleibt
 * nur der alte Weg über die Paketliste.
 */
export async function dateiAlsPuffer(pfad, beiFortschritt) {

    demoBremse();

    const antwort = await fetch(davUrl(pfad), { method: "GET", headers: kopfzeilen() });

    if (antwort.status === 401 || antwort.status === 403) {
        throw new Error("ANMELDUNG");
    }

    if (antwort.status === 404) {
        throw new Error("NICHT_GEFUNDEN");
    }

    if (!antwort.ok) {
        throw new Error(`Datei konnte nicht geladen werden (${antwort.status})`);
    }

    const gesamt = Number(antwort.headers.get("Content-Length") || 0);

    if (!antwort.body) {
        return antwort.arrayBuffer();
    }

    const leser = antwort.body.getReader();

    let geladen = 0;

    if (gesamt > 0) {

        const ziel = new Uint8Array(gesamt);

        for (;;) {

            const { done, value } = await leser.read();

            if (done) {
                break;
            }

            // Ein Server, der mehr schickt als angekündigt, darf nicht
            // über das Ende hinausschreiben.
            if (geladen + value.length > gesamt) {
                throw new Error("Die Datei ist länger als angekündigt");
            }

            ziel.set(value, geladen);
            geladen += value.length;
            beiFortschritt?.(geladen, gesamt);

        }

        return ziel.buffer;

    }

    const teile = [];

    for (;;) {

        const { done, value } = await leser.read();

        if (done) {
            break;
        }

        teile.push(value);
        geladen += value.length;
        beiFortschritt?.(geladen, 0);

    }

    const ziel = new Uint8Array(geladen);
    let stelle = 0;

    for (const teil of teile) {
        ziel.set(teil, stelle);
        stelle += teil.length;
    }

    return ziel.buffer;

}

// Holt einen Anhang als Blob. Eine direkte Adresse gibt es nicht - der
// Abruf braucht die Zugangsdaten, deshalb geht er durch den Proxy und
// die Oberfläche baut daraus eine blob:-Adresse zum Öffnen.
//
// beiFortschritt(geladen, gesamt) ist optional und wird während des
// Ladens laufend aufgerufen - gedacht für grosse Dateien wie die
// 3D-Modelle, bei denen ein stummer Balken-loser Moment zu lange
// dauert. "gesamt" ist 0, wenn der Server keine Länge mitschickt.
export async function anhangHolen(pfad, beiFortschritt) {

    demoBremse();

    const antwort = await fetch(davUrl(pfad), { method: "GET", headers: kopfzeilen() });

    if (antwort.status === 401 || antwort.status === 403) {
        throw new Error("ANMELDUNG");
    }

    if (antwort.status === 404) {
        throw new Error("NICHT_GEFUNDEN");
    }

    if (!antwort.ok) {
        throw new Error(`Anhang konnte nicht geladen werden (${antwort.status})`);
    }

    if (!beiFortschritt || !antwort.body) {
        return antwort.blob();
    }

    // Content-Length darf eine Seite auch bei fremder Herkunft lesen
    // (CORS-Safelist) - der Proxy muss dafür nichts freigeben.
    const gesamt = Number(antwort.headers.get("Content-Length") || 0);
    const leser = antwort.body.getReader();
    const teile = [];

    let geladen = 0;

    for (;;) {

        const { done, value } = await leser.read();

        if (done) {
            break;
        }

        teile.push(value);
        geladen += value.length;
        beiFortschritt(geladen, gesamt);

    }

    return new Blob(teile, { type: antwort.headers.get("Content-Type") || "application/octet-stream" });

}

// Löscht einen Anhang. Eine schon verschwundene Datei (404) gilt als
// erledigt - das Löschen soll nie der Grund sein, warum ein Projekt
// nicht gespeichert werden kann.
export async function anhangLoeschen(pfad) {

    demoBremse();

    const antwort = await fetch(davUrl(pfad), { method: "DELETE", headers: kopfzeilen() });

    if (!antwort.ok && antwort.status !== 404) {
        throw new Error(`Anhang konnte nicht gelöscht werden (${antwort.status})`);
    }

}

// ------------------------------------------------------------
// Hilfsfunktionen
// ------------------------------------------------------------

export function neueId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function jetzt() {
    return new Date().toISOString();
}

function cacheLesen(dateiname, ersatz) {

    try {
        const roh = localStorage.getItem(CACHE_PRAEFIX + dateiname);
        return roh ? JSON.parse(roh) : ersatz;
    } catch (fehler) {
        return ersatz;
    }

}

function cacheSchreiben(dateiname, inhalt) {

    try {
        localStorage.setItem(CACHE_PRAEFIX + dateiname, JSON.stringify(inhalt));
    } catch (fehler) {
        console.warn("Zwischenspeicher voll:", fehler);
    }

}

// Server- und lokalen Stand pro Eintrag (per id) zusammenführen – der
// neuere updatedAt gewinnt, nur auf einer Seite bekannte Einträge
// bleiben erhalten.
function zusammenfuehren(serverListe, lokaleListe) {

    const nachId = new Map();

    (Array.isArray(serverListe) ? serverListe : []).forEach(e => {
        if (e && e.id) {
            nachId.set(e.id, e);
        }
    });

    (Array.isArray(lokaleListe) ? lokaleListe : []).forEach(e => {

        if (!e || !e.id) {
            return;
        }

        const vorhanden = nachId.get(e.id);

        if (!vorhanden || String(e.updatedAt || "") > String(vorhanden.updatedAt || "")) {
            nachId.set(e.id, e);
        }

    });

    return [...nachId.values()];

}

// Grabsteine, die lange genug herumliegen, endgültig entfernen – lange
// genug, dass auch ein wochenlang ungenutztes Gerät die Löschung über
// den updatedAt-Abgleich noch mitbekommt.
function grabsteineAufraeumen(liste) {

    const grenze = Date.now() - GRABSTEIN_TAGE * 86400000;

    return liste.filter(e =>
        !e._geloescht || new Date(e.updatedAt || 0).getTime() > grenze
    );

}

// ------------------------------------------------------------
// Eine JSON-Datei als Liste von Einträgen
//
// Jeder Eintrag braucht eine eindeutige "id"; "updatedAt" und
// "_geloescht" verwaltet dieser Speicher selbst (mit Unterstrich, weil
// Projekte, Notizen und Adressen ein eigenes Feld "geloescht" fuer ihren
// Papierkorb haben - das ist etwas anderes). Die Datei wird immer
// nach id sortiert geschrieben – dadurch ist ihr Inhalt bei gleichem
// Datenstand byte-gleich, und der Abgleich erkennt zuverlässig, ob
// überhaupt geschrieben werden muss.
//
// Alles, was die App speichert, läuft über diese eine Bauart: auch die
// Konfiguration (id = "namen", "projektStatus") und der Menüplan
// (id = Datum) sind einfach Listen mit sprechenden ids.
// ------------------------------------------------------------

const sammlungen = [];
let taktLaeuft = false;

function taktStarten() {

    if (taktLaeuft) {
        return;
    }

    taktLaeuft = true;

    const alleAbgleichen = () => sammlungen.forEach(s => s.abgleichen());

    setInterval(() => {
        if (document.visibilityState === "visible") {
            alleAbgleichen();
        }
    }, ABGLEICH_INTERVALL);

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            alleAbgleichen();
        }
    });

    window.addEventListener("online", alleAbgleichen);

}

// Pro Dateiname gibt es genau eine Sammlung - sonst haetten zwei
// Module auf derselben Seite (z.B. Kalender und Namensliste, die sich
// beide konfiguration.json teilen) getrennte Staende.
const offeneSammlungen = new Map();

export function liste(dateiname) {

    const datei = dateiname.endsWith(".json") ? dateiname : dateiname + ".json";

    if (offeneSammlungen.has(datei)) {
        return offeneSammlungen.get(datei);
    }

    let eintraege = cacheLesen(datei, []);
    let zustand = "laden";
    let warteschlange = Promise.resolve();

    const horcher = [];

    function sichtbare() {
        return eintraege.filter(e => !e._geloescht);
    }

    function melden() {
        horcher.forEach(h => h(sichtbare(), zustand));
    }

    function sortiert(liste) {
        return [...liste].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }

    // Lokale Änderung sofort übernehmen (die Oberfläche soll nicht auf
    // das Netz warten), danach abgleichen.
    function lokal(geaenderte) {

        const nachId = new Map(eintraege.map(e => [e.id, e]));

        geaenderte.forEach(e => {
            nachId.set(e.id, { ...e, updatedAt: jetzt() });
        });

        eintraege = [...nachId.values()];
        cacheSchreiben(datei, eintraege);
        melden();

    }

    async function abgleichenJetzt() {

        if (!istDemo() && !navigator.onLine) {
            zustand = "offline";
            melden();
            return;
        }

        try {

            const serverListe = await dateiLesen(datei);
            const vorher = sortiert(Array.isArray(serverListe) ? serverListe : []);
            const zusammen = sortiert(grabsteineAufraeumen(zusammenfuehren(vorher, eintraege)));

            const serverHatNichts = serverListe === null;

            if (serverHatNichts && zusammen.length === 0) {

                // Nichts auf dem Server, nichts lokal: nicht schreiben.
                // Sonst entstünden leere Dateien an einer womöglich
                // falschen Stelle, und der eigentliche Grund (die Datei
                // liegt woanders) bliebe unsichtbar.
                zustand = "leer";
                melden();
                return;

            }

            if (JSON.stringify(zusammen) !== JSON.stringify(vorher)) {
                await dateiSchreiben(datei, zusammen);
            }

            eintraege = zusammen;
            cacheSchreiben(datei, eintraege);
            zustand = "bereit";

        } catch (fehler) {

            console.warn(`"${datei}" konnte nicht abgeglichen werden:`, fehler);
            zustand = { ANMELDUNG: "anmeldung", FORMAT: "format" }[fehler.message] || "fehler";

        }

        melden();

    }

    const sammlung = {

        name: datei,

        // Callback bekommt (eintraege ohne Grabsteine, zustand) und wird
        // sofort mit dem zwischengespeicherten Stand aufgerufen.
        beiAenderung(callback) {
            horcher.push(callback);
            callback(sichtbare(), zustand);
            return () => horcher.splice(horcher.indexOf(callback), 1);
        },

        alle() {
            return sichtbare();
        },

        zustand() {
            return zustand;
        },

        // Anlegen oder ändern. Ohne id wird eine vergeben und
        // zurückgegeben.
        setzen(eintrag) {

            const mitId = { ...eintrag, id: eintrag.id || neueId() };

            lokal([mitId]);
            sammlung.abgleichen();

            return mitId.id;

        },

        // Nur einzelne Felder aendern - der Rest des Eintrags bleibt.
        // (setzen() ersetzt den ganzen Eintrag.) Ein Feld auf undefined
        // zu setzen entfernt es. Gibt es die id noch nicht, wird der
        // Eintrag angelegt - praktisch fuer Daten mit sprechender id wie
        // den Menueplan (id = Datum).
        aendern(id, felder) {

            const vorhanden = eintraege.find(e => e.id === id);

            lokal([{ ...(vorhanden || {}), id, ...felder }]);
            sammlung.abgleichen();

        },

        setzenMehrere(liste) {

            if (liste.length === 0) {
                return;
            }

            lokal(liste.map(e => ({ ...e, id: e.id || neueId() })));
            sammlung.abgleichen();

        },

        loeschen(id) {

            const vorhanden = eintraege.find(e => e.id === id);

            if (!vorhanden) {
                return;
            }

            // Grabstein statt Entfernen – siehe Kopfkommentar.
            lokal([{ id, _geloescht: true }]);
            sammlung.abgleichen();

        },

        loeschenMehrere(ids) {

            const vorhandene = ids.filter(id => eintraege.some(e => e.id === id));

            if (vorhandene.length === 0) {
                return;
            }

            lokal(vorhandene.map(id => ({ id, _geloescht: true })));
            sammlung.abgleichen();

        },

        abgleichen() {
            warteschlange = warteschlange.then(abgleichenJetzt);
            return warteschlange;
        },

        start() {
            melden();
            taktStarten();
            return sammlung.abgleichen();
        }

    };

    sammlungen.push(sammlung);
    offeneSammlungen.set(datei, sammlung);

    return sammlung;

}

// Kurzer Text für eine Statuszeile in der Oberfläche.
export function zustandText(zustand) {

    if (istDemo()) {
        return "Nicht angemeldet – Beispieldaten, Änderungen bleiben in diesem Browser";
    }

    // Bei allem ausser "alles in Ordnung" die Serverantwort mit anzeigen.
    const anhang = ["leer", "fehler", "format"].includes(zustand) && letzterLesestatus
        ? ` · ${letzterLesestatus}`
        : "";

    return grundText(zustand) + anhang;

}

function grundText(zustand) {

    return {
        laden: "Lädt…",
        bereit: "Synchronisiert",
        offline: "Offline – zeigt den zuletzt geladenen Stand",
        anmeldung: "Passwort stimmt nicht – unter ⚙ neu eingeben",
        leer: "Keine Daten gefunden",
        format: "Datei hat das falsche Format – bitte die Dateien aus _nextcloud/ hochladen, nicht aus _export/",
        fehler: "Nicht erreichbar – zeigt den zuletzt geladenen Stand"
    }[zustand] || "";

}
