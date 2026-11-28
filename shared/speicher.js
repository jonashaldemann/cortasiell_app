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
// - Zugriff über einen offenen Freigabelink mit Bearbeitungsrecht
//   (public.php/dav/files/<token>/). Kein Nextcloud-Konto nötig, der
//   Zugriff reicht nur in diesen einen Ordner.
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

// Token der Nextcloud-Freigabe für den Ordner cortasiell_app/
// (Freigabe mit Bearbeitungsrecht, ohne Passwort). Leer = Demomodus.
// Lässt sich pro Gerät mit localStorage["cortasiell_token"] übersteuern.
const FREIGABE_TOKEN = "";

const PROXY_PRODUKTIV = "https://zeit-proxy.haldejonas.workers.dev";
const PROXY_PORT = 8787; // siehe werkzeuge/lokaler-proxy.py

const CACHE_PRAEFIX = "cortasiell_cache_";
const DEMO_PRAEFIX = "cortasiell_demo_";
const TOKEN_SCHLUESSEL = "cortasiell_token";

const ABGLEICH_INTERVALL = 30000; // ms, nur solange der Tab sichtbar ist
const GRABSTEIN_TAGE = 30;

const DEMO_SEED_URL = new URL("../demo/seed.json", import.meta.url).href;

// ------------------------------------------------------------
// Zugang
// ------------------------------------------------------------

// Entwicklung heisst: localhost - oder eine Adresse im Heimnetz, damit
// sich die App auch vom Telefon aus gegen den Rechner testen laesst.
function istLokal() {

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

// Zum Ausprobieren laesst sich der Token auch per Adresszeile setzen:
//   .../kalender/?token=AbCdEf123
// Er wandert dann in den localStorage und gilt fuer alle Module auf
// derselben Adresse (localStorage gilt pro Herkunft, nicht pro Ordner).
(function tokenAusAdresszeile() {

    const ausUrl = new URLSearchParams(location.search).get("token");

    if (ausUrl !== null) {

        if (ausUrl.trim()) {
            localStorage.setItem(TOKEN_SCHLUESSEL, ausUrl.trim());
        } else {
            localStorage.removeItem(TOKEN_SCHLUESSEL);
        }

        // Token wieder aus der Adresse nehmen, damit er nicht im Verlauf
        // oder in einem geteilten Link stehen bleibt.
        history.replaceState(null, "", location.pathname + location.hash);

    }

})();

export function token() {
    return (localStorage.getItem(TOKEN_SCHLUESSEL) || FREIGABE_TOKEN || "").trim();
}

export function tokenSetzen(neu) {

    const sauber = String(neu || "").trim();

    if (sauber) {
        localStorage.setItem(TOKEN_SCHLUESSEL, sauber);
    } else {
        localStorage.removeItem(TOKEN_SCHLUESSEL);
    }

}

export function istDemo() {
    return !token();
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

    const pfad = `public.php/dav/files/${token()}/${dateiname}`;

    return `${proxyBasis()}?path=${encodeURIComponent(pfad)}`;

}

// Eine Freigabe ohne Passwort braucht keine Zugangsdaten; manche
// Nextcloud-Fassungen erwarten den Basic-Kopf mit dem Token als
// Benutzernamen trotzdem, darum wird er mitgeschickt.
function kopfzeilen(zusatz = {}) {
    return { Authorization: "Basic " + btoa(token() + ":"), ...zusatz };
}

async function dateiLesen(dateiname) {

    if (istDemo()) {
        return demoLesen(dateiname);
    }

    const antwort = await fetch(davUrl(dateiname), { method: "GET", headers: kopfzeilen() });

    if (antwort.status === 404) {
        return null;
    }

    if (!antwort.ok) {
        throw new Error(`Lesen fehlgeschlagen (${antwort.status})`);
    }

    const text = await antwort.text();

    return text.trim() ? JSON.parse(text) : null;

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

    if (!antwort.ok) {
        throw new Error(`Speichern fehlgeschlagen (${antwort.status})`);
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

            if (JSON.stringify(zusammen) !== JSON.stringify(vorher)) {
                await dateiSchreiben(datei, zusammen);
            }

            eintraege = zusammen;
            cacheSchreiben(datei, eintraege);
            zustand = "bereit";

        } catch (fehler) {

            console.warn(`"${datei}" konnte nicht abgeglichen werden:`, fehler);
            zustand = "fehler";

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
        return "Demomodus – Änderungen bleiben nur in diesem Browser";
    }

    return {
        laden: "Lädt…",
        bereit: "Synchronisiert",
        offline: "Offline – zeigt den zuletzt geladenen Stand",
        fehler: "Nicht erreichbar – zeigt den zuletzt geladenen Stand"
    }[zustand] || "";

}
