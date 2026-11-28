import { liste } from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt das Zahnrad ein

console.log("App gestartet");

// Linien-Icons aus shared/icons.svg (siehe shared/theme.css, .ic).
const ICONS_URL = new URL("../shared/icons.svg", import.meta.url).href;

function icon(name, klasse = "ic") {
    return `<svg class="${klasse}"><use href="${ICONS_URL}#${name}"></use></svg>`;
}

function escapeHtml(text) {

    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

}

// Zentrale Apps-Script-URL – nur an dieser einen Stelle eintragen.
const APPS_SCRIPT_URL =
    "https://script.google.com/macros/s/AKfycbyVwnfs4p18AwLoe6nPTRh6Du6nZTD8B7PnPYpmR2etwV8bAZz4csgj0P7cglCt99Rtyw/exec";

// Schlüssel für alles, was lokal überleben muss (Zustand & Fragen-Cache).
const ZUSTAND_KEY = "cortasiell_zustand";
const FRAGEN_CACHE_KEY = "cortasiell_fragen_cache";

// Additive Hierarchie: "alle Vorräte" enthält automatisch "nur das
// nötigste", "inkl. Einrichtung" enthält automatisch beides davor.
// Die Strings müssen exakt so auch in der Spalte "Inventartyp" im
// Google Sheet stehen.
const UMFANG_STUFEN = [
    "nur das nötigste",
    "alle Vorräte",
    "inkl. Einrichtung"
];

// Beschriftung der Umfang-Karten. Die Schlüssel müssen exakt den
// Strings oben (und damit der Spalte "Inventartyp") entsprechen.
const UMFANG_TEXTE = {
    "nur das nötigste": { name: "Nur das Nötigste", text: "Grundvorräte", symbol: "einkauf" },
    "alle Vorräte": { name: "Alle Vorräte", text: "Küche, Keller, Bad", symbol: "inventar" },
    "inkl. Einrichtung": { name: "Inkl. Einrichtung", text: "Auch Geschirr, Werkzeug, Wäsche", symbol: "menuplan" }
};

let alleFragen = [];
let fragen = [];
let inventur = [];
let neueEintraege = [];
let aktuelleFrage = 0;
let abgeschlossen = false;
let synchronisiert = false;
let umfang = null;

// Einkaufsliste auf der Nextcloud (shared/speicher.js). Wird nur
// gebraucht, um am Schluss fehlende Produkte direkt auf die Liste zu
// legen - die Inventur selbst läuft weiter ganz ohne Anmeldung.
let einkaufsSammlung = null;
let einkaufsEintraege = [];

init();

async function init() {

    abonniereEinkaufsliste();

    await ladeFragenMitCache();

    ladeZustand();

    if (umfang) {
        fragen = filtereFragenNachUmfang(alleFragen, umfang);
    }

    if (abgeschlossen && !synchronisiert) {

        // Es liegt eine fertig ausgefüllte, aber noch nicht
        // bestätigt synchronisierte Inventur vor (z.B. weil beim
        // letzten Mal die Verbindung abgerissen ist). Nicht neu
        // starten, sondern gleich wieder synchronisieren versuchen.
        zeigeAbschluss();
        synchronisieren();

    } else if (abgeschlossen && synchronisiert) {

        // Letzte Inventur ist erfolgreich durch. Sauberer Neustart,
        // inkl. erneuter Abfrage des gewünschten Umfangs.
        inventur = [];
        neueEintraege = [];
        aktuelleFrage = 0;
        abgeschlossen = false;
        synchronisiert = false;
        umfang = null;

        speichereZustand();

        zeigeUmfangAuswahl();

    } else if (!umfang) {

        // Ganz neue Session, es wurde noch kein Umfang gewählt.
        zeigeUmfangAuswahl();

    } else {

        // Laufende, noch nicht abgeschlossene Inventur fortsetzen.
        zeigeFrage();

    }

}

function filtereFragenNachUmfang(liste, gewaehlterUmfang) {

    const gewaehlterIndex = UMFANG_STUFEN.indexOf(gewaehlterUmfang);

    return liste.filter(f => {

        const typIndex = UMFANG_STUFEN.indexOf(
            String(f.inventartyp).trim()
        );

        return typIndex !== -1 && typIndex <= gewaehlterIndex;

    });

}

// Alles, was die Seite zeigt, landet in diesem einen Bereich.
function inhalt() {
    return document.getElementById("inhalt");
}

function setzeUntertitel(text) {
    document.getElementById("untertitel").textContent = text;
}

function zeigeUmfangAuswahl() {

    setzeUntertitel("Was möchtest du prüfen?");

    inhalt().innerHTML = `
        <div class="inv-umfaenge">
            ${UMFANG_STUFEN.map(stufe => {

                const beschriftung = UMFANG_TEXTE[stufe];

                return `
                    <button type="button" class="karte inv-umfang" data-umfang="${escapeHtml(stufe)}">
                        ${icon(beschriftung.symbol, "ic ic-gross")}
                        <span class="inv-umfang-text">
                            <span class="inv-umfang-name">${escapeHtml(beschriftung.name)}</span>
                            <span class="inv-umfang-zeile">${escapeHtml(beschriftung.text)}</span>
                        </span>
                        ${icon("pfeil-rechts", "ic inv-umfang-pfeil")}
                    </button>
                `;

            }).join("")}
        </div>

        <a class="karte inv-tabellen-karte" href="https://docs.google.com/spreadsheets/d/1quUTPga4PCQjNZEHI-0A9TblDgEmisRSYCHnADz5QTo/edit?gid=0#gid=0" target="_blank" rel="noopener">
            ${icon("tabelle", "ic ic-gross")}
            <span class="inv-umfang-text">
                <span class="inv-umfang-name">Inventar-Tabelle</span>
                <span class="inv-umfang-zeile">In Google Sheets öffnen</span>
            </span>
            ${icon("extern", "ic inv-umfang-pfeil")}
        </a>
    `;

    inhalt().querySelectorAll("[data-umfang]").forEach(knopf => {
        knopf.addEventListener("click", () => waehleUmfang(knopf.dataset.umfang));
    });

}

function waehleUmfang(gewaehlterUmfang) {

    umfang = gewaehlterUmfang;
    fragen = filtereFragenNachUmfang(alleFragen, umfang);

    inventur = [];
    neueEintraege = [];
    aktuelleFrage = 0;
    abgeschlossen = false;
    synchronisiert = false;

    speichereZustand();

    zeigeFrage();

}

async function ladeFragenMitCache() {

    try {

        const response = await fetch(APPS_SCRIPT_URL);

        alleFragen = await response.json();

        localStorage.setItem(
            FRAGEN_CACHE_KEY,
            JSON.stringify(alleFragen)
        );

        console.log("Fragen online geladen und zwischengespeichert:", alleFragen);

    } catch (error) {

        console.warn(
            "Fragen konnten nicht online geladen werden, versuche Cache:",
            error
        );

        const cache = localStorage.getItem(FRAGEN_CACHE_KEY);

        if (cache) {

            alleFragen = JSON.parse(cache);

            console.log("Fragen aus lokalem Cache geladen:", alleFragen);

        } else {

            alleFragen = [];

            zeigeFehler(
                "Keine Internetverbindung und keine gespeicherten " +
                "Fragen vorhanden. Bitte einmal mit Internetverbindung " +
                "starten, damit die Fragen lokal gespeichert werden."
            );

        }

    }

}

function ladeZustand() {

    const gespeichert = localStorage.getItem(ZUSTAND_KEY);

    if (!gespeichert) {
        return;
    }

    const zustand = JSON.parse(gespeichert);

    inventur = zustand.inventur || [];
    neueEintraege = zustand.neueEintraege || [];
    aktuelleFrage = zustand.aktuelleFrage || 0;
    abgeschlossen = zustand.abgeschlossen || false;
    synchronisiert = zustand.synchronisiert || false;
    umfang = zustand.umfang || null;

}

function speichereZustand() {

    localStorage.setItem(
        ZUSTAND_KEY,
        JSON.stringify({
            inventur,
            neueEintraege,
            aktuelleFrage,
            abgeschlossen,
            synchronisiert,
            umfang
        })
    );

}

function zeigeFehler(text) {

    inhalt().innerHTML = `<div class="karte inv-karte"><p class="inv-fehler">${escapeHtml(text)}</p></div>`;

}

function zeigeFrage() {

    if (!fragen[aktuelleFrage]) {

        console.log("Keine weitere Frage vorhanden");

        return;
    }

    const frage = fragen[aktuelleFrage];
    const typ = String(frage.erfassungstyp).trim();

    setzeUntertitel(
        `${UMFANG_TEXTE[umfang]?.name || umfang} · ${inventur.length} von ${fragen.length} geprüft`
    );

    const fortschritt = fragen.length
        ? Math.round((aktuelleFrage / fragen.length) * 100)
        : 0;

    inhalt().innerHTML = `
        <div class="karte inv-karte">

            <div class="inv-fortschritt"><span style="width:${fortschritt}%"></span></div>

            <p class="rubrik inv-ort">${escapeHtml(frage.ort)}</p>

            ${typ === "Menge" ? mengenFrageHtml(frage) : jaNeinFrageHtml(frage, typ)}

            <div class="inv-navi">
                <button type="button" class="text-link" data-aktion="zurueck" ${aktuelleFrage === 0 ? "disabled" : ""}>
                    ${icon("pfeil-links", "ic ic-klein")} Zurück
                </button>
                <span class="inv-zaehler">${aktuelleFrage + 1} / ${fragen.length}</span>
                <button type="button" class="text-link" data-aktion="vor" ${aktuelleFrage >= fragen.length - 1 ? "disabled" : ""}>
                    Vor ${icon("pfeil-rechts", "ic ic-klein")}
                </button>
            </div>

            <button type="button" class="text-link inv-neuer-eintrag" data-aktion="neu">
                ${icon("plus", "ic ic-klein")} Neuer Eintrag
            </button>

        </div>
    `;

    frageVerdrahten();

}

// Die Frage selbst - der Produktname steht in Medium im Satz.
function frageTextHtml(frage, typ) {

    const produkt = `<span class="produkt">${escapeHtml(frage.produkt)}</span>`;

    if (typ === "vorhanden") {
        return `${produkt} vorhanden?`;
    }

    if (typ === "genügend") {
        return `Genügend ${produkt} vorhanden?`;
    }

    if (/^Minimum\s+\d/i.test(typ)) {
        // Spalte C steht jetzt z.B. "Minimum 1" oder "Minimum 20" statt
        // einer nackten Zahl, damit im Sheet selbst klar ist, was die
        // Zahl bedeutet.
        const minimumWert = typ.replace(/^Minimum\s+/i, "").trim();
        return `Mindestens ${escapeHtml(minimumWert)} ${escapeHtml(frage.einheit)} ${produkt} vorhanden?`;
    }

    if (!isNaN(Number(typ))) {
        // Rückwärtskompatibel: ältere Zeilen, die noch eine nackte Zahl
        // statt "Minimum N" in Spalte C haben.
        return `Mindestens ${escapeHtml(typ)} ${escapeHtml(frage.einheit)} ${produkt} vorhanden?`;
    }

    return produkt;

}

function jaNeinFrageHtml(frage, typ) {

    // "Unverändert" nur anbieten, wenn es überhaupt einen bisherigen
    // Wert gibt, den man übernehmen könnte - und nur bei den Fragetypen,
    // die das schon bisher angeboten haben.
    const zeigeUnveraendert =
        typ === "genügend" || /^Minimum\s+\d/i.test(typ) || !isNaN(Number(typ));

    const bisherigerWert = String(frage.info || "").trim();

    const unveraendert = (zeigeUnveraendert && bisherigerWert)
        ? `<button type="button" class="inv-unveraendert" data-aktion="unveraendert">Unverändert (${escapeHtml(bisherigerWert)})</button>`
        : "";

    return `
        <h2 class="inv-frage">${frageTextHtml(frage, typ)}</h2>

        <div class="inv-antworten">
            <div class="inv-ja-nein">
                <button type="button" class="primaer" data-aktion="ja">
                    ${icon("haken", "ic ic-klein")} Ja
                </button>
                <button type="button" data-aktion="nein">Nein</button>
            </div>
            ${unveraendert}
        </div>
    `;

}

function mengenFrageHtml(frage) {

    // Wurde diese Zeile schon in dieser Sitzung beantwortet (z.B. vor
    // einem Zurück/Vor), zeigt das Feld den eigenen Wert statt wieder
    // den ursprünglichen Sheet-Wert - sonst sieht es so aus, als wäre
    // die Eingabe beim Navigieren verloren gegangen (siehe Feedback).
    const vorhandeneAntwort = bereitsBeantwortet(frage.zeile);
    const anzeigeWert = vorhandeneAntwort ? vorhandeneAntwort.wert : (frage.info || 0);

    return `
        <h2 class="inv-frage">Wie viele <span class="produkt">${escapeHtml(frage.produkt)}</span>?</h2>

        <div class="inv-antworten">

            <div class="mengen-feld">
                <button type="button" class="rund-knopf inv-schritt" data-schritt="-1" aria-label="Weniger">
                    ${icon("minus", "ic")}
                </button>
                <input
                    type="number"
                    id="anzahlFeld"
                    value="${escapeHtml(anzeigeWert)}"
                    min="0"
                    inputmode="numeric"
                    onfocus="this.select()"
                >
                <button type="button" class="rund-knopf inv-schritt" data-schritt="1" aria-label="Mehr">
                    ${icon("plus", "ic")}
                </button>
            </div>

            <p class="inv-einheit">${escapeHtml(frage.einheit)}</p>

            <button type="button" class="primaer inv-weiter" data-aktion="menge">Speichern &amp; weiter</button>

        </div>
    `;

}

// Die Knöpfe der Fragekarte werden nach jedem Zeichnen neu verbunden -
// die Karte wird komplett ersetzt.
function frageVerdrahten() {

    const aktionen = {
        zurueck,
        vor,
        neu: zeigeNeuerEintragFormular,
        ja: antwortJa,
        nein: antwortNein,
        unveraendert: antwortUnveraendert,
        menge: speichereAnzahl
    };

    inhalt().querySelectorAll("[data-aktion]").forEach(knopf => {
        knopf.addEventListener("click", () => aktionen[knopf.dataset.aktion]?.());
    });

    const feld = document.getElementById("anzahlFeld");

    if (feld) {

        // Läuft bei jedem Tastendruck mit (statt den Wert nur beim Klick
        // auf "Speichern & weiter" auszulesen) - deckt zwei Probleme ab,
        // die sich in der Praxis als "Eingabe nach Zurück/Vor weg"
        // gezeigt haben (siehe Feedback): 1) "Zurück"/"Vor" lasen den
        // Feldwert bisher nie aus, 2) auf Android kann der Klick auf
        // einen Button das letzte Zeichen aus dem Eingabefeld überholen.
        feld.addEventListener("input", () => anzahlLaufendSpeichern(feld.value));

        feld.addEventListener("keydown", e => {
            if (e.key === "Enter") {
                e.preventDefault();
                speichereAnzahl();
            }
        });

        inhalt().querySelectorAll("[data-schritt]").forEach(knopf => {
            knopf.addEventListener("click", () => mengeAendern(Number(knopf.dataset.schritt)));
        });

    }

}

function mengeAendern(schritt) {

    const feld = document.getElementById("anzahlFeld");

    if (!feld) {
        return;
    }

    feld.value = Math.max(0, (Number(feld.value) || 0) + schritt);
    anzahlLaufendSpeichern(feld.value);

}

function zurueck() {

    if (aktuelleFrage === 0) {
        return;
    }

    aktuelleFrage--;

    speichereZustand();

    zeigeFrage();

}

function vor() {

    if (aktuelleFrage >= fragen.length - 1) {
        return;
    }

    aktuelleFrage++;

    speichereZustand();

    zeigeFrage();

}

function geheZumStart() {

    // Zeigt nur die Auswahlseite an – der laufende Fortschritt bleibt
    // unangetastet, bis tatsächlich ein Umfang gewählt wird
    // (waehleUmfang() setzt dann den Zustand zurück).
    zeigeUmfangAuswahl();

}

// Trägt die Antwort zur jeweiligen Sheet-Zeile ein. Gibt es für diese
// Zeile bereits einen Wert (z.B. weil die Frage nach einem Zurück/Vor
// erneut beantwortet wurde), wird er ersetzt statt dupliziert – so
// bleibt "eine Zeile = ein Eintrag" auch bei freier Navigation erhalten.
function speichereAntwort(zeile, wert) {

    const bestehenderIndex =
        inventur.findIndex(eintrag => eintrag.zeile === zeile);

    if (bestehenderIndex !== -1) {
        inventur[bestehenderIndex].wert = wert;
    } else {
        inventur.push({ zeile, wert });
    }

}

// Für die Anzeige beim erneuten Besuch einer Frage (per Zurück/Vor):
// schon diese Sitzung beantwortete Zeilen sollen den eigenen Wert zeigen,
// nicht den ursprünglichen Sheet-Wert.
function bereitsBeantwortet(zeile) {
    return inventur.find(eintrag => eintrag.zeile === zeile);
}


function antwortUnveraendert() {

    speichereAntwort(
        fragen[aktuelleFrage].zeile,
        fragen[aktuelleFrage].info
    );

    naechsteFrage();
}

function antwortJa() {

    speichereAntwort(fragen[aktuelleFrage].zeile, "ja");

    naechsteFrage();
}


function antwortNein() {

    speichereAntwort(fragen[aktuelleFrage].zeile, "nein");

    naechsteFrage();
}

function zeigeNeuerEintragFormular() {

    inhalt().innerHTML = `
        <div class="karte inv-karte">

            <h2 class="inv-frage">Neuer Eintrag</h2>

            <div class="inv-formular">
                <input type="text" id="neuOrt" placeholder="Ort">
                <input type="text" id="neuProdukt" placeholder="Produkt">
                <input type="text" id="neuMenge" placeholder="Menge (z.B. 5 kg)">
            </div>

            <div class="inv-formular-aktionen">
                <button type="button" data-aktion="abbrechen">Abbrechen</button>
                <button type="button" class="primaer" data-aktion="speichern">Speichern</button>
            </div>

        </div>
    `;

    inhalt().querySelector("[data-aktion='abbrechen']").addEventListener("click", zeigeFrage);
    inhalt().querySelector("[data-aktion='speichern']").addEventListener("click", speichereNeuerEintrag);

    document.getElementById("neuProdukt").focus();

}

function speichereNeuerEintrag() {

    const ort =
        document.getElementById("neuOrt").value.trim();

    const produkt =
        document.getElementById("neuProdukt").value.trim();

    const menge =
        document.getElementById("neuMenge").value.trim();

    if (!produkt) {

        alert("Bitte mindestens ein Produkt eingeben.");

        return;
    }

    neueEintraege.push({
        tempId:
            "neu_" + Date.now() + "_" +
            Math.random().toString(36).slice(2, 8),
        ort,
        produkt,
        menge
    });

    speichereZustand();

    // Zurück zur Frage, bei der wir unterbrochen haben – der
    // Fortschritt der eigentlichen Inventur bleibt unangetastet.
    zeigeFrage();

}

// Läuft bei jedem Tastendruck im Mengen-Feld mit (statt den Wert nur beim
// Klick auf "Speichern & Weiter" auszulesen) - deckt zwei Probleme ab, die
// sich in der Praxis als "Eingabe nach Zurück/Vor weg" gezeigt haben
// (siehe Feedback): 1) "Zurück"/"Vor" lasen den Feldwert bisher nie aus,
// 2) auf Android kann der Klick auf einen Button das letzte Zeichen aus
// dem Eingabefeld überholen (Tastatur noch nicht fertig verarbeitet),
// wodurch selbst "Speichern & Weiter" einen veralteten Wert liest.
function anzahlLaufendSpeichern(wert) {
    speichereAntwort(fragen[aktuelleFrage].zeile, wert);
}

function speichereAnzahl() {

    const wert =
        document.getElementById("anzahlFeld").value;

    speichereAntwort(fragen[aktuelleFrage].zeile, wert);

    naechsteFrage();
}

function naechsteFrage() {

    aktuelleFrage++;

    if (aktuelleFrage < fragen.length) {

        // Nach jeder einzelnen Antwort sofort sichern – so geht bei
        // einem Absturz/Tab-Kill höchstens die aktuelle Frage
        // verloren, nie der bisherige Fortschritt.
        speichereZustand();

        zeigeFrage();

    } else {

        abgeschlossen = true;
        synchronisiert = false;

        speichereZustand();

        zeigeAbschluss();

        // Gleich den ersten Sync-Versuch anstossen. Klappt er nicht
        // (kein Netz, Verbindungsabbruch), bleibt die Inventur als
        // "pending" gespeichert und wird beim nächsten App-Start
        // bzw. sobald wieder Netz da ist, automatisch erneut versucht.
        synchronisieren();

    }

}

// Deckt sich bewusst NICHT mit istVorhanden() in inventar/apps_script.js
// (das fragt "ist es vorhanden?") - hier geht es um "fehlt es?", und
// zwar nach denselben Regeln wie in der Einkaufsliste
// (einkaufsliste.js, istAlsFehlendMarkiert).
function antwortBedeutetFehlend(erfassungstyp, wert) {

    const typ = String(erfassungstyp || "").trim();
    const antwort = String(wert ?? "").trim().toLowerCase();

    if (typ === "Menge") {
        return !(Number(wert) > 0);
    }

    if (typ === "genügend" || /^Minimum\s+\d/i.test(typ)) {
        return antwort === "nein";
    }

    return false;

}

// Die in dieser Inventur als fehlend beantworteten Produkte.
function fehlendeProdukte() {

    return inventur
        .map(antwort => {
            const frage = fragen.find(f => f.zeile === antwort.zeile);
            return frage ? { frage, wert: antwort.wert } : null;
        })
        .filter(Boolean)
        .filter(e => antwortBedeutetFehlend(e.frage.erfassungstyp, e.wert))
        .map(e => e.frage);

}

// Steht dieses Produkt schon auf der Einkaufsliste? Geprüft wird über
// die Sheet-Zeile - genau das Feld, mit dem auch "Fehlendes holen" in
// der Einkaufsliste Doppeleinträge vermeidet.
function schonAufDerListe(zeile) {
    return einkaufsEintraege.some(e => e.inventarZeile === zeile);
}

function zeigeAbschluss() {

    const fehlend = fehlendeProdukte();

    setzeUntertitel(
        `${UMFANG_TEXTE[umfang]?.name || umfang || "Inventur"} · ` +
        new Date().toLocaleDateString("de-CH", { day: "numeric", month: "long", year: "numeric" })
    );

    inhalt().innerHTML = `
        <div class="inv-abschluss">

            <div class="inv-kennzahlen">
                <div class="karte inv-kennzahl">
                    <span class="inv-zahl">${inventur.length}</span>
                    <span class="inv-kennzahl-text">geprüft</span>
                </div>
                <div class="karte inv-kennzahl">
                    <span class="inv-zahl">${fehlend.length}</span>
                    <span class="inv-kennzahl-text">fehlen</span>
                </div>
            </div>

            ${fehlend.length ? `
                <h2 class="rubrik inv-fehlt-titel">Fehlt</h2>
                <div class="karte inv-fehlt">
                    ${fehlend.map(f => `
                        <div class="inv-fehlt-zeile karte-zeile">
                            <span class="inv-fehlt-produkt">${escapeHtml(f.produkt)}</span>
                            <span class="inv-fehlt-ort">${escapeHtml(f.ort)}</span>
                            <button type="button" class="inv-auf-liste"
                                    data-zeile="${escapeHtml(f.zeile)}"
                                    data-produkt="${escapeHtml(f.produkt)}"
                                    ${schonAufDerListe(f.zeile) ? "disabled" : ""}
                                    title="Auf die Einkaufsliste setzen">
                                ${schonAufDerListe(f.zeile) ? icon("haken", "ic ic-klein") : icon("plus", "ic ic-klein")}
                            </button>
                        </div>
                    `).join("")}
                </div>
            ` : `<p class="hinweis-text inv-nichts-fehlt">Es fehlt nichts – alles ist da.</p>`}

            <button type="button" class="primaer inv-sync-gross" data-aktion="sync">
                ${icon("synchronisieren", "ic")}
                Synchronisieren
            </button>

        </div>
    `;

    inhalt().querySelector("[data-aktion='sync']").addEventListener("click", () => synchronisieren());

    inhalt().querySelectorAll("[data-zeile]").forEach(knopf => {
        knopf.addEventListener("click", () => aufEinkaufsliste(knopf));
    });

}

// Ein fehlendes Produkt direkt auf die Einkaufsliste legen.
function aufEinkaufsliste(knopf) {

    if (!einkaufsSammlung) {
        alert("Die Einkaufsliste ist nicht erreichbar.");
        return;
    }

    const zeile = Number(knopf.dataset.zeile);

    const maxReihenfolge = einkaufsEintraege.reduce(
        (max, e) => Math.max(max, e.reihenfolge ?? 0),
        -1
    );

    einkaufsSammlung.setzen({
        text: knopf.dataset.produkt,
        erledigt: false,
        reihenfolge: maxReihenfolge + 1,
        inventarZeile: zeile
    });

    knopf.disabled = true;
    knopf.innerHTML = icon("haken", "ic ic-klein");

}

// Die Einkaufsliste wird nur gelesen, um Doppeleinträge zu erkennen -
// ohne Anmeldung bleibt sie leer und das Hinzufügen landet im lokalen
// Zwischenspeicher, bis jemand angemeldet ist.
function abonniereEinkaufsliste() {

    einkaufsSammlung = liste("einkaufsliste");

    einkaufsSammlung.beiAenderung(eintraege => {

        einkaufsEintraege = eintraege;

        // Steht gerade die Abschlussseite offen, die Haken nachziehen.
        if (abgeschlossen && document.getElementById("inhalt")?.querySelector(".inv-abschluss")) {
            zeigeAbschluss();
        }

    });

    einkaufsSammlung.start();

}

function zeigeSpeicher() {

    let ausgabe = "";

    for (let i = 0; i < localStorage.length; i++) {

        const key = localStorage.key(i);
        const value = localStorage.getItem(key);

        ausgabe += key + ": " + value + "\n";
    }

    alert(ausgabe);
}

if ("serviceWorker" in navigator) {

    navigator.serviceWorker
        .register("./service-worker.js")
        .then(() => {

            console.log("Service Worker registriert");

        });

}

// Sobald der Browser erkennt, dass wieder Netz da ist (während die
// App offen ist), automatisch einen neuen Sync-Versuch anstossen,
// falls noch eine unsynchronisierte Inventur aussteht.
window.addEventListener("online", () => {

    if (abgeschlossen && !synchronisiert) {

        console.log("Verbindung wiederhergestellt – versuche erneut zu synchronisieren.");

        synchronisieren();

    }

});

async function synchronisieren() {

    if (inventur.length === 0 && neueEintraege.length === 0) {

        // Weder Antworten noch neue Einträge vorhanden – nichts zu senden.
        zeigeSyncStatus("Noch keine Antworten zum Synchronisieren.");

        return;
    }

    const url = APPS_SCRIPT_URL;

    const payload = {
        daten: inventur,
        neu: neueEintraege
    };

    zeigeSyncStatus("Übertrage...");

    try {

        // Senden bleibt bewusst no-cors: die Antwort von doPost
        // wollen wir hier gar nicht lesen, nur die Daten hinschicken.
        await fetch(url, {
            method: "POST",
            mode: "no-cors",
            body: JSON.stringify(payload)
        });

        const bestaetigt = await warteAufBestaetigung(url, inventur, neueEintraege);

        if (bestaetigt) {

            const zeitpunkt = new Date().toLocaleTimeString(
                "de-CH",
                { hour: "2-digit", minute: "2-digit" }
            );

            // Neue Einträge sind jetzt bestätigt im Sheet – aus der
            // lokalen Warteschlange entfernen, damit sie bei einem
            // künftigen Sync nicht nochmals mitgeschickt werden.
            neueEintraege = [];

            if (abgeschlossen) {

                zeigeSyncStatus(
                    `Inventur übertragen und bestätigt (${zeitpunkt})`
                );

                synchronisiert = true;

            } else {

                // Teil-Sicherung mitten in der Inventur: die bisher
                // beantworteten Fragen sind sicher im Sheet, das
                // Ausfüllen geht danach normal weiter.
                zeigeSyncStatus(
                    `Zwischenstand gesichert (${zeitpunkt}) – ` +
                    `${inventur.length} von ${fragen.length} beantwortet.`
                );

            }

            speichereZustand();

        } else {

            zeigeSyncStatus(
                "Gesendet, aber nicht bestätigt – vermutlich " +
                "keine oder eine instabile Verbindung. Die Daten " +
                "bleiben lokal gespeichert und werden beim nächsten " +
                "Öffnen der App bzw. sobald wieder Netz da ist, " +
                "automatisch erneut versucht. Du kannst es auch " +
                "jederzeit über den Button unten erneut versuchen."
            );

        }

    } catch (error) {

        console.error(error);

        zeigeSyncStatus(
            "Verbindung derzeit nicht möglich. Die Daten " +
            "bleiben lokal gespeichert – bitte später erneut " +
            "versuchen, sobald wieder Netz vorhanden ist."
        );

    }

}

// Lädt die aktuellen Daten per doGet neu (normaler, unproblematischer
// Cross-Origin-GET) und prüft, ob die gerade gesendeten Werte in den
// betroffenen Zeilen wirklich im Sheet angekommen sind. Das Verfahren
// ist idempotent: mehrfaches Senden derselben Inventur überschreibt
// dieselben Zeilen einfach erneut mit denselben Werten – schadet also
// nicht, falls ein Sync-Versuch mehrfach nötig ist.
async function warteAufBestaetigung(url, erwarteteEintraege, erwarteteNeueEintraege = [], versuche = 5, wartezeitMs = 1500) {

    for (let i = 0; i < versuche; i++) {

        await warte(wartezeitMs);

        try {

            const antwort = await fetch(url);
            const aktuelleDaten = await antwort.json();

            const passenUpdates = erwarteteEintraege.every(eintrag => {

                const zeile = aktuelleDaten.find(
                    f => f.zeile === eintrag.zeile
                );

                return zeile &&
                    String(zeile.info) === String(eintrag.wert);

            });

            const passenNeue = erwarteteNeueEintraege.every(eintrag =>

                aktuelleDaten.some(
                    f => f.erfasstId === eintrag.tempId
                )

            );

            if (passenUpdates && passenNeue) {
                return true;
            }

        } catch (error) {

            console.error("Prüfung fehlgeschlagen:", error);

        }

    }

    return false;

}

function warte(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function zeigeSyncStatus(text) {

    const statusEl = document.getElementById("syncStatus");

    if (statusEl) {
        statusEl.innerHTML = icon("offline-gespeichert", "ic ic-klein") + " " + text;
    }

}

function hilfeOeffnen() {
    document.getElementById("hilfeOverlay").classList.remove("hidden");
}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

// Von den onclick-Handlern im HTML aus erreichbar (bei ES-Modulen sind
// Top-Level-Funktionen sonst nicht global sichtbar).
window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;
window.geheZumStart = geheZumStart;
window.synchronisieren = synchronisieren;