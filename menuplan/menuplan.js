import { liste } from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { bekannteNamenAbonnieren, personenProTag } from "../shared/namen.js";

const WOCHENTAGE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const STICKY_NAME_KEY = "cortasiell_menuplan_zustaendigkeit";

// Gleiches Apps-Script-Deployment wie im Inventar-Modul (siehe
// inventar/app.js) - hat direkten Zugriff aufs Inventar-Sheet und ruft
// von dort aus die Anthropic-API auf (Key liegt serverseitig in den
// Script-Properties, nie im Client-Code).
const INVENTAR_APPS_SCRIPT_URL =
    "https://script.google.com/macros/s/AKfycbyVwnfs4p18AwLoe6nPTRh6Du6nZTD8B7PnPYpmR2etwV8bAZz4csgj0P7cglCt99Rtyw/exec";

const heute = new Date();

// Wer wann da ist, kommt aus denselben Kalender-Ereignissen wie im
// Kalender selbst - die Namen werden aus den Titeln erkannt
// (shared/namen.js), nicht mehr separat gespeichert.
let anwesende = new Map(); // "YYYY-MM-DD" -> string[]
let menuplanDaten = {}; // "YYYY-MM-DD" -> { kuechenchef, zmorge, zmittag, znacht }

let ereignisse = [];
let gelernteNamen = [];
let menuplanSammlung = null;
let einkaufsSammlung = null;
let fensterVonId = "";
let fensterBisId = "";

// Verhindert, dass ein Realtime-Update mitten im Tippen (oder beim
// Wechsel zwischen zwei Textfeldern) das ganze Raster neu aufbaut und
// dabei noch ungespeicherten Text zerstört. Solange irgendein Feld
// fokussiert ist, wird render() zurückgestellt und nach kurzer
// Verzögerung nachgeholt (die Verzögerung überbrückt den Moment
// zwischen "altes Feld verliert Fokus" und "neues Feld erhält Fokus"
// beim Wechsel per Tab/Klick).
let irgendEinFeldFokussiert = false;
let nachgeholtesRenderTimeout = null;

function escapeHtml(text) {

    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

}

function pad(n) {
    return String(n).padStart(2, "0");
}

function datumZuId(datum) {
    return `${datum.getFullYear()}-${pad(datum.getMonth() + 1)}-${pad(datum.getDate())}`;
}

const MONATE_KURZ = [
    "Jan.", "Feb.", "März", "April", "Mai", "Juni",
    "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."
];

function formatDatumKurz(id) {
    const datum = new Date(id);
    return `${WOCHENTAGE[(datum.getUTCDay() + 6) % 7]} ${datum.getUTCDate()}. ${MONATE_KURZ[datum.getUTCMonth()]}`;
}

function init() {

    const von = new Date(heute.getFullYear(), heute.getMonth(), heute.getDate());
    const bis = new Date(von);
    bis.setDate(von.getDate() + 27); // "nächste vier Wochen"

    fensterVonId = datumZuId(von);
    fensterBisId = datumZuId(bis);

    const ereignisSammlung = liste("ereignisse");

    ereignisSammlung.beiAenderung(eintraege => {
        ereignisse = eintraege;
        anwesendeNeuBerechnen();
        render();
    });

    bekannteNamenAbonnieren(namen => {
        gelernteNamen = namen;
        anwesendeNeuBerechnen();
        render();
    });

    menuplanSammlung = liste("menuplan");

    menuplanSammlung.beiAenderung(eintraege => {
        menuplanDaten = Object.fromEntries(eintraege.map(e => [e.id, e]));
        render();
    });

    einkaufsSammlung = liste("einkaufsliste");

    ereignisSammlung.start();
    menuplanSammlung.start();
    einkaufsSammlung.start();

    const nameFeld = document.getElementById("schnellNameFeld");
    nameFeld.value = localStorage.getItem(STICKY_NAME_KEY) || "";

}

function anwesendeNeuBerechnen() {
    anwesende = personenProTag(ereignisse, gelernteNamen, fensterVonId, fensterBisId);
}

function feldFokus(fokussiert) {

    irgendEinFeldFokussiert = fokussiert;
    clearTimeout(nachgeholtesRenderTimeout);

    if (!fokussiert) {

        nachgeholtesRenderTimeout = setTimeout(() => {
            if (!irgendEinFeldFokussiert) {
                render();
            }
        }, 250);

    }

}

function render() {

    if (irgendEinFeldFokussiert) {
        return; // wird nachgeholt, sobald kein Feld mehr fokussiert ist
    }

    const box = document.getElementById("tageListe");

    const tageIds = [...anwesende.keys()].sort();

    if (tageIds.length === 0) {
        box.innerHTML = `<p class="mp-leer">Keine Tage mit eingetragenen Personen in den nächsten vier Wochen.</p>`;
        return;
    }

    // Am Browser eine Tabelle, auf dem Handy eine Karte pro Tag - beides
    // aus derselben Auszeichnung, nur anders gesetzt (siehe style.css).
    box.innerHTML = `
        <div class="mp-kopf">
            <span>Tag</span>
            <span>Küchenchef</span>
            <span>Zmorge</span>
            <span>Zmittag</span>
            <span>Znacht</span>
        </div>
        ${tageIds.map(id => renderTag(id)).join("")}
    `;

}

function renderTag(tagId) {

    const personen = anwesende.get(tagId) || [];
    const eintrag = menuplanDaten[tagId] || {};
    const chef = eintrag.kuechenchef || "";

    // Wie bisher: jede anwesende Person ist antippbar, die gewählte ist
    // gefüllt. Nochmals antippen hebt die Wahl auf.
    const chips = personen.map(name => `
        <button
            class="chip ${name === chef ? "aktiv" : ""}"
            data-name="${escapeHtml(name)}"
            onclick="window.kuechenchefSetzen('${tagId}', this.dataset.name)"
        >${escapeHtml(name)}</button>
    `).join("");

    const feld = (schluessel, beschriftung) => `
        <label class="mp-feld">
            <span class="rubrik">${beschriftung}</span>
            <textarea rows="2" placeholder="–"
                onfocus="window.feldFokus(true)"
                onblur="window.feldFokus(false); window.menuFeldSpeichern('${tagId}', '${schluessel}', this.value)"
            >${escapeHtml(eintrag[schluessel])}</textarea>
        </label>
    `;

    return `
        <div class="mp-zeile karte-zeile">
            <div class="mp-tag">
                <span class="mp-datum">${formatDatumKurz(tagId)}</span>
                ${personen.length ? `<span class="mp-anwesende">${escapeHtml(personen.join(", "))}</span>` : ""}
            </div>
            <div class="mp-chef">${chips || `<span class="etikett">niemand da</span>`}</div>
            ${feld("zmorge", "Zmorge")}
            ${feld("zmittag", "Zmittag")}
            ${feld("znacht", "Znacht")}
        </div>
    `;

}

function kuechenchefSetzen(tagId, name) {

    const bisheriger = menuplanDaten[tagId]?.kuechenchef || "";
    const neuerChef = bisheriger === name ? "" : name;

    menuplanSammlung.aendern(tagId, { kuechenchef: neuerChef });

}

function menuFeldSpeichern(tagId, feld, wert) {
    menuplanSammlung.aendern(tagId, { [feld]: wert });
}

function schnellNameGeaendert() {
    const name = document.getElementById("schnellNameFeld").value.trim();
    localStorage.setItem(STICKY_NAME_KEY, name);
}

function schnellHinzufuegen() {

    const itemFeld = document.getElementById("schnellItemFeld");
    const nameFeld = document.getElementById("schnellNameFeld");

    const text = itemFeld.value.trim();
    if (!text) {
        return;
    }

    const name = nameFeld.value.trim();
    localStorage.setItem(STICKY_NAME_KEY, name);

    // reihenfolge als Zeitstempel statt fortlaufender Zahl – ans Ende
    // gehört der neue Eintrag so oder so.
    einkaufsSammlung.setzen({
        text,
        erledigt: false,
        reihenfolge: Date.now(),
        ...(name ? { angepinnterName: name } : {})
    });

    itemFeld.value = "";
    itemFeld.focus();

}

// --- KI-Menüvorschläge aus dem Inventar ---

function kiVorschlaegeOeffnen() {

    document.getElementById("kiVorschlaegeOverlay").classList.remove("hidden");
    document.getElementById("kiVorschlaegeInhalt").innerHTML =
        `<p class="hinweis-text">Lädt Vorschläge aus dem Vorrat …</p>`;

    kiVorschlaegeLaden();

}

function kiVorschlaegeSchliessen() {
    document.getElementById("kiVorschlaegeOverlay").classList.add("hidden");
}

function renderRezeptKarte(rezept) {

    const zutaten = Array.isArray(rezept.zusatzZutaten) ? rezept.zusatzZutaten : [];

    return `
        <div class="rezept-karte">
            <h3>${escapeHtml(rezept.titel || "Rezept")}</h3>
            <p>${escapeHtml(rezept.zubereitung || "")}</p>
            <p class="zusatz-zutaten">
                ${zutaten.length ? "Zusätzlich benötigt: " + zutaten.map(escapeHtml).join(", ") : "Keine zusätzlichen Zutaten nötig."}
            </p>
        </div>
    `;

}

async function kiVorschlaegeLaden() {

    const box = document.getElementById("kiVorschlaegeInhalt");

    try {

        // Bewusst GET statt POST: bei POST an eine Apps-Script-Web-App
        // liefert das automatische Redirect-Folgen (macht fetch() von
        // sich aus) zuverlässig einen kaputten 405 zurück - ein
        // altbekanntes Google-Apps-Script-Verhalten. GET funktioniert
        // nachweislich (siehe auch der bestehende Aufruf in
        // inventar/app.js), deshalb hier als Query-Parameter statt Body.
        const antwort = await fetch(INVENTAR_APPS_SCRIPT_URL + "?aktion=menuvorschlaege");

        const ergebnis = await antwort.json();

        if (ergebnis.fehler) {
            box.innerHTML = `<p class="hinweis-text">⚠️ ${escapeHtml(ergebnis.fehler)}</p>`;
            return;
        }

        const rezepte = ergebnis.rezepte || [];

        box.innerHTML = rezepte.length
            ? rezepte.map(renderRezeptKarte).join("")
            : `<p class="hinweis-text">Keine Vorschläge erhalten.</p>`;

    } catch (fehler) {

        console.error("Menüvorschläge konnten nicht geladen werden:", fehler);
        box.innerHTML = `<p class="hinweis-text">⚠️ Vorschläge konnten nicht geladen werden. Bitte Internetverbindung prüfen.</p>`;

    }

}

window.kiVorschlaegeOeffnen = kiVorschlaegeOeffnen;
window.kiVorschlaegeSchliessen = kiVorschlaegeSchliessen;

window.feldFokus = feldFokus;
function hilfeOeffnen() {
    document.getElementById("hilfeOverlay").classList.remove("hidden");
}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;
window.kuechenchefSetzen = kuechenchefSetzen;
window.menuFeldSpeichern = menuFeldSpeichern;
window.schnellNameGeaendert = schnellNameGeaendert;
window.schnellHinzufuegen = schnellHinzufuegen;

init();

if ("serviceWorker" in navigator) {

    navigator.serviceWorker
        .register("./service-worker.js")
        .then(() => {

            console.log("Menüplan Service Worker registriert");

        });

}
