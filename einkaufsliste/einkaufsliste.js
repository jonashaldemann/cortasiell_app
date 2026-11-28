import { liste, zustandText } from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { verschiebbarMachen } from "../shared/drag-reorder.js";
import { bekannteNamenAbonnieren, namenAusText } from "../shared/namen.js";

// Gleiches Apps-Script-Deployment wie Inventar/Menüplan (siehe
// inventar/app.js) - der normale doGet() ohne aktion-Parameter liefert die
// komplette Inventarliste inkl. erfassungstyp/info, die hier nur noch
// client-seitig gefiltert wird (siehe istAlsFehlendMarkiert()).
const INVENTAR_APPS_SCRIPT_URL =
    "https://script.google.com/macros/s/AKfycbyVwnfs4p18AwLoe6nPTRh6Du6nZTD8B7PnPYpmR2etwV8bAZz4csgj0P7cglCt99Rtyw/exec";

let alleEintraege = []; // [{ id, text, erledigt, reihenfolge, angepinnterName, inventarZeile }]

// Wer laut Kalender in den naechsten Tagen da ist: dieselbe Datei wie im
// Kalender (ereignisse.json), die Namen werden hier genauso aus den
// Titeln erkannt wie dort (shared/namen.js). So kann man einen Einkauf
// direkt einer Person zuordnen, die bald kommt, ohne den Namen zu tippen.
let anwesendeNamen = [];
let gelernteNamen = [];
let einkaufsSammlung = null;
const VORSCHAU_TAGE = 21;
let bearbeiteterNamePinId = null;
let bearbeitetesTextId = null;
let aktiverFilterName = null;

// Gleiche Handy/Browser-Grenze wie in kalender.js/projekte.js. Auf dem
// Handy ist der angepinnte Name in der Liste (nicht im Filter) gekürzt,
// damit Text/Tag/Aktionen eher auf einer Zeile bleiben.
const handyBreiteMedia = window.matchMedia("(max-width: 899px)");

function kuerzeTagFuerListe(name) {

    if (!handyBreiteMedia.matches || name.length <= 4) {
        return name;
    }

    return name.slice(0, 1) + "…" + name.slice(-1);

}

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

let einkaufslisteDrag;

function init() {

    einkaufslisteDrag = verschiebbarMachen({
        container: document.getElementById("aktiveListe"),
        itemSelector: ".einkaufs-zeile",
        griffSelector: ".zeile-griff",
        onDrop: einkaufslisteReihenfolgeGespeichert
    });

    abonniereAnwesende();

    bekannteNamenAbonnieren(namen => {
        gelernteNamen = namen;
        anwesendeNeuBerechnen();
        render();
    });

    einkaufsSammlung = liste("einkaufsliste");

    einkaufsSammlung.beiAenderung((eintraege, zustand) => {

        alleEintraege = [...eintraege].sort((a, b) => (a.reihenfolge ?? 0) - (b.reihenfolge ?? 0));
        statusAnzeigen(zustand);

        // Ein Abgleich, der genau während einer Ziehgeste eintrifft, würde
        // die Liste per innerHTML ersetzen und damit den Knoten unter dem
        // Zeiger zerstören - deshalb während des Verschiebens zurück-
        // stellen; danach wird ohnehin neu gezeichnet.
        if (!einkaufslisteDrag.istAktiv()) {
            render();
        }

    });

    einkaufsSammlung.start();

    handyBreiteMedia.addEventListener("change", render);

}

let ereignisse = [];

function abonniereAnwesende() {

    const ereignisSammlung = liste("ereignisse");

    ereignisSammlung.beiAenderung(eintraege => {
        ereignisse = eintraege;
        anwesendeNeuBerechnen();
        render();
    });

    ereignisSammlung.start();

}

// Wer in den naechsten VORSCHAU_TAGE Tagen in einem Ereignistitel
// vorkommt - in der Reihenfolge, in der die Leute eintreffen.
function anwesendeNeuBerechnen() {

    const pad = n => String(n).padStart(2, "0");
    const alsId = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());

    const heute = new Date();
    heute.setHours(0, 0, 0, 0);

    const bis = new Date(heute);
    bis.setDate(bis.getDate() + VORSCHAU_TAGE);

    const vonId = alsId(heute);
    const bisId = alsId(bis);

    const treffer = ereignisse
        .filter(e => String(e.bisDatum || e.vonDatum) >= vonId && String(e.vonDatum) <= bisId)
        .filter(e => !e.projektId)
        .sort((a, b) => String(a.vonDatum).localeCompare(String(b.vonDatum)));

    const gesehen = [];

    treffer.forEach(e => {
        namenAusText(e.titel, gelernteNamen).forEach(name => {
            if (!gesehen.includes(name)) {
                gesehen.push(name);
            }
        });
    });

    anwesendeNamen = gesehen;

}

function statusAnzeigen(zustand) {

    const box = document.getElementById("ekStatus");

    if (!box) {
        return;
    }

    box.textContent = zustandText(zustand);
    box.classList.toggle("warnung", ["fehler", "offline", "format", "leer", "anmeldung"].includes(zustand));

}

// Namen fuer den Namens-Picker: zuerst die, die laut Kalender bald da
// sind, danach alle weiteren bekannten.
function vorschlagsNamen() {

    const weitere = [...new Set([
        ...gelernteNamen,
        ...alleEintraege.map(e => e.angepinnterName).filter(Boolean)
    ])]
        .filter(n => !anwesendeNamen.includes(n))
        .sort((a, b) => a.localeCompare(b, "de"));

    return [...anwesendeNamen, ...weitere];

}

function render() {

    renderUntertitel();
    renderFilterLeiste();

    const sichtbar = aktiverFilterName
        ? alleEintraege.filter(e => e.angepinnterName === aktiverFilterName)
        : alleEintraege;

    const aktive = sichtbar.filter(e => !e.erledigt);
    const erledigte = sichtbar.filter(e => e.erledigt);

    renderAktiveListe(aktive);
    renderErledigtBereich(erledigte);

}

function renderUntertitel() {

    const box = document.getElementById("ekUntertitel");

    if (!box) {
        return;
    }

    const offen = alleEintraege.filter(e => !e.erledigt).length;

    box.textContent = `${offen} offen · abhaken verschiebt nach unten`;

}

function renderFilterLeiste() {

    const box = document.getElementById("filterLeiste");
    if (!box) {
        return;
    }

    const inListe = [...new Set(alleEintraege.map(e => e.angepinnterName).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, "de"));

    // Wer bald da ist, aber noch nichts auf der Liste hat, erscheint
    // trotzdem als Chip: antippen, Artikel eintippen - er wird dann
    // automatisch dieser Person zugeordnet.
    const ausKalender = anwesendeNamen.filter(n => !inListe.includes(n));

    if (inListe.length === 0 && ausKalender.length === 0) {
        box.innerHTML = "";
        return;
    }

    const chip = (n, ausDemKalender) => `
        <button class="chip ${aktiverFilterName === n ? "aktiv" : ""}"
                onclick="window.filterSetzen('${encodeURIComponent(n)}')"
                title="${ausDemKalender ? "Laut Kalender bald da" : "Steht auf der Liste"}">
            ${ausDemKalender ? icon("kalender", "ic ic-klein") : ""}${escapeHtml(n)}
        </button>
    `;

    box.innerHTML = `
        <button class="chip ${!aktiverFilterName ? "aktiv" : ""}" onclick="window.filterSetzen(null)">Alle</button>
        ${inListe.map(n => chip(n, false)).join("")}
        ${ausKalender.map(n => chip(n, true)).join("")}
    `;

}

function filterSetzen(name) {
    aktiverFilterName = name === null ? null : decodeURIComponent(name);
    render();
}

function renderZeileText(eintrag) {

    if (bearbeitetesTextId === eintrag.id) {

        return `
            <div class="zeile-bearbeiten-block">
                <input
                    type="text"
                    class="text-bearbeiten-feld"
                    value="${escapeHtml(eintrag.text)}"
                    onkeydown="if(event.key==='Enter'){event.preventDefault();window.elementTextSpeichern('${eintrag.id}');}"
                >
                <input
                    type="url"
                    class="link-bearbeiten-feld"
                    placeholder="Link (optional)"
                    value="${escapeHtml(eintrag.link || "")}"
                    onkeydown="if(event.key==='Enter'){event.preventDefault();window.elementTextSpeichern('${eintrag.id}');}"
                >
            </div>
            <button class="row-action" onclick="window.elementTextSpeichern('${eintrag.id}')" title="Speichern">
                ${icon("haken", "ic ic-klein")}
            </button>
        `;

    }

    return `<span class="zeile-text" onclick="window.elementBearbeitenOeffnen('${eintrag.id}')">${escapeHtml(eintrag.text)}</span>`;

}

// Etiketten am Zeilenende: woher der Eintrag stammt, ob ein Link
// hinterlegt ist und wem er zugeordnet wurde.
function renderEtiketten(eintrag) {

    const teile = [];

    if (eintrag.inventarZeile !== undefined) {
        teile.push(`<span class="etikett" title="Aus dem Inventar übernommen">${icon("inventar", "ic ic-klein")}Inventar</span>`);
    }

    if (eintrag.link) {
        teile.push(`
            <a class="etikett" href="${escapeHtml(eintrag.link)}" target="_blank" rel="noopener"
               title="Link öffnen" onclick="event.stopPropagation()">${icon("link", "ic ic-klein")}Link</a>
        `);
    }

    return teile.join("");

}

function renderPinBereich(eintrag) {

    if (bearbeiteterNamePinId === eintrag.id) {

        return `
            <input
                type="text"
                class="pin-feld"
                value="${escapeHtml(eintrag.angepinnterName || "")}"
                placeholder="Name"
                onkeydown="if(event.key==='Enter'){event.preventDefault();window.namePinSpeichern('${eintrag.id}');}"
            >
            <button class="row-action" onclick="window.namePinSpeichern('${eintrag.id}')" title="Speichern">✓</button>
        `;

    }

    if (eintrag.angepinnterName) {

        return `
            <button class="etikett person" onclick="window.namePinOeffnen('${eintrag.id}')" title="${escapeHtml(eintrag.angepinnterName)}">
                ${escapeHtml(kuerzeTagFuerListe(eintrag.angepinnterName))}
            </button>
        `;

    }

    return `
        <button class="pin-button" onclick="window.namePinOeffnen('${eintrag.id}')" title="Namen zuweisen">
            ${icon("person", "ic ic-klein")}
        </button>
    `;

}

// Vorschlagsknoepfe unter der Zeile, solange der Name bearbeitet wird.
function renderPinVorschlaege(eintrag) {

    if (bearbeiteterNamePinId !== eintrag.id) {
        return "";
    }

    const namen = vorschlagsNamen();

    if (namen.length === 0) {
        return "";
    }

    return `
        <div class="pin-vorschlaege">
            ${namen.map(n => `
                <button class="chip ${eintrag.angepinnterName === n ? "aktiv" : ""}"
                        onclick="window.namePinWaehlen('${eintrag.id}', '${encodeURIComponent(n)}')">
                    ${anwesendeNamen.includes(n) ? icon("kalender", "ic ic-klein") : ""}${escapeHtml(n)}
                </button>
            `).join("")}
        </div>
    `;

}

function renderAktiveListe(aktive) {

    const box = document.getElementById("aktiveListe");

    if (aktive.length === 0) {
        box.innerHTML = `<p class="ek-leer">Noch nichts auf der Liste.</p>`;
        return;
    }

    // Bewusst KEIN Löschen-Button hier: ein offener Eintrag lässt sich nur
    // abhaken, nicht direkt entfernen - sonst könnte er mit einem
    // einzigen Fehlklick verschwinden (siehe Feedback). Löschen geht erst
    // nach dem Abhaken, per "Alle löschen" unten (mit Bestätigung).
    box.innerHTML = aktive.map(e => `
        <div class="einkaufs-zeile karte-zeile" data-id="${e.id}">
            <div class="zeile-griff" title="Zum Verschieben ziehen">${icon("griff", "ic ic-klein")}</div>
            <input type="checkbox" onchange="window.erledigtGeaendert('${e.id}', this.checked)">
            ${renderZeileText(e)}
            <div class="zeile-pin">${renderEtiketten(e)}${renderPinBereich(e)}</div>
            ${renderPinVorschlaege(e)}
        </div>
    `).join("");

}

function renderErledigtBereich(erledigte) {

    const box = document.getElementById("erledigtBereich");

    if (erledigte.length === 0) {
        box.innerHTML = "";
        return;
    }

    box.innerHTML = `
        <div class="erledigt-kopf">
            <h2 class="rubrik">Erledigt · ${erledigte.length}</h2>
            <button class="text-link" onclick="window.erledigteLoeschen()">Alle löschen</button>
        </div>
        <div class="einkaufs-liste karte">
            ${erledigte.map(e => `
                <div class="einkaufs-zeile karte-zeile erledigt">
                    <div class="zeile-griff-platzhalter"></div>
                    <input type="checkbox" checked onchange="window.erledigtGeaendert('${e.id}', this.checked)">
                    ${renderZeileText(e)}
                    <div class="zeile-pin">
                        ${renderEtiketten(e)}
                        ${e.angepinnterName ? `<span class="etikett person" title="${escapeHtml(e.angepinnterName)}">${escapeHtml(kuerzeTagFuerListe(e.angepinnterName))}</span>` : ""}
                    </div>
                    <button class="row-action" onclick="window.elementLoeschen('${e.id}')" title="Entfernen">✕</button>
                </div>
            `).join("")}
        </div>
    `;

}

async function elementHinzufuegen() {

    const feld = document.getElementById("neuesElementFeld");
    const text = feld.value.trim();

    if (!text) {
        return;
    }

    const maxReihenfolge = alleEintraege.reduce((max, e) => Math.max(max, e.reihenfolge ?? 0), -1);

    const daten = {
        text,
        erledigt: false,
        reihenfolge: maxReihenfolge + 1
    };

    // Ist gerade nach einem Namen gefiltert, gleich mit anpinnen - sonst
    // würde das neue Element in der gefilterten Ansicht sofort wieder
    // verschwinden (siehe Feedback).
    if (aktiverFilterName) {
        daten.angepinnterName = aktiverFilterName;
    }

    einkaufsSammlung.setzen(daten);

    feld.value = "";
    feld.focus();

}

// Deckt sich bewusst NICHT mit istVorhanden() in inventar/apps_script.js
// (das fragt "ist es vorhanden?") - hier geht es um "fehlt es?", und zwar
// nur für die drei explizit genannten Ja/Nein-Fragetypen (nicht für
// "vorhanden", das meist Einrichtung/Ausstattung statt Einkaufsliste-
// taugliche Vorräte betrifft).
function istAlsFehlendMarkiert(erfassungstyp, info) {

    const typ = String(erfassungstyp || "").trim();
    const wert = String(info ?? "").trim().toLowerCase();

    if (typ === "Menge") {
        return !(Number(info) > 0);
    }

    if (typ === "genügend" || /^Minimum\s+\d/i.test(typ)) {
        return wert === "nein";
    }

    return false;

}

async function inventarFehlendesHolen() {

    const button = document.getElementById("inventarHolenButton");
    const urspruenglicherInhalt = button.innerHTML;

    button.disabled = true;
    button.textContent = "Lädt …";

    try {

        const antwort = await fetch(INVENTAR_APPS_SCRIPT_URL);

        if (!antwort.ok) {
            throw new Error("Status " + antwort.status);
        }

        const inventar = await antwort.json();

        const fehlend = inventar.filter(zeile => zeile.produkt && istAlsFehlendMarkiert(zeile.erfassungstyp, zeile.info));

        // Zeilen, die schon einmal (egal ob noch offen oder bereits
        // abgehakt) aus dem Inventar übernommen wurden, nicht nochmal
        // hinzufügen - sonst würde jeder erneute Klick Duplikate anlegen.
        const bereitsUebernommeneZeilen = new Set(
            alleEintraege.filter(e => e.inventarZeile !== undefined).map(e => e.inventarZeile)
        );

        const neueEintraege = fehlend.filter(zeile => !bereitsUebernommeneZeilen.has(zeile.zeile));

        if (neueEintraege.length === 0) {
            alert(fehlend.length === 0
                ? "Aktuell ist laut Inventar nichts als fehlend markiert."
                : "Alle als fehlend markierten Produkte stehen schon auf der Liste.");
            return;
        }

        let naechsteReihenfolge = alleEintraege.reduce((max, e) => Math.max(max, e.reihenfolge ?? 0), -1) + 1;

        einkaufsSammlung.setzenMehrere(neueEintraege.map(zeile => {

            const daten = {
                text: zeile.produkt,
                erledigt: false,
                reihenfolge: naechsteReihenfolge++,
                inventarZeile: zeile.zeile
            };

            if (aktiverFilterName) {
                daten.angepinnterName = aktiverFilterName;
            }

            return daten;

        }));

        alert(`${neueEintraege.length} fehlende Produkt(e) aus dem Inventar hinzugefügt.`);

    } catch (fehler) {

        console.error("Fehlendes aus Inventar holen fehlgeschlagen:", fehler);
        alert("Fehlendes aus dem Inventar holen ist fehlgeschlagen: " + fehler.message);

    } finally {

        button.disabled = false;
        button.innerHTML = urspruenglicherInhalt;

    }

}

function erledigtGeaendert(id, erledigt) {
    einkaufsSammlung.aendern(id, { erledigt });
}

function elementLoeschen(id) {
    einkaufsSammlung.loeschen(id);
}

async function erledigteLoeschen() {

    const erledigte = alleEintraege.filter(e => e.erledigt);

    if (erledigte.length === 0) {
        return;
    }

    if (!confirm(`${erledigte.length} erledigte Einträge löschen?`)) {
        return;
    }

    einkaufsSammlung.loeschenMehrere(erledigte.map(e => e.id));

}

function elementBearbeitenOeffnen(id) {
    bearbeitetesTextId = id;
    render();
    document.querySelector(".text-bearbeiten-feld")?.focus();
}

async function elementTextSpeichern(id) {

    const textFeld = document.querySelector(".text-bearbeiten-feld");
    const linkFeld = document.querySelector(".link-bearbeiten-feld");

    const text = textFeld ? textFeld.value.trim() : "";
    const link = linkFeld ? linkFeld.value.trim() : "";

    if (text) {
        einkaufsSammlung.aendern(id, { text, link: link || undefined });
    }

    bearbeitetesTextId = null;
    render();

}

function namePinOeffnen(id) {
    bearbeiteterNamePinId = id;
    render();
    document.querySelector(".pin-feld")?.focus();
}

async function namePinWaehlen(id, kodierterName) {

    const name = decodeURIComponent(kodierterName);
    const eintrag = alleEintraege.find(e => e.id === id);
    const schonGesetzt = eintrag?.angepinnterName === name;

    einkaufsSammlung.aendern(id, { angepinnterName: schonGesetzt ? undefined : name });

    bearbeiteterNamePinId = null;
    render();

}

async function namePinSpeichern(id) {

    const feld = document.querySelector(".pin-feld");
    const name = feld ? feld.value.trim() : "";

    einkaufsSammlung.aendern(id, { angepinnterName: name || undefined });

    bearbeiteterNamePinId = null;
    render();

}

// Verschieben per Griff - siehe shared/drag-reorder.js (Pointer Events statt
// nativer HTML5-Drag&Drop-API, damit es auch auf dem Handy funktioniert).
function einkaufslisteReihenfolgeGespeichert(neueReihenfolge) {

    einkaufsSammlung.setzenMehrere(
        neueReihenfolge
            .map((id, i) => {
                const vorhanden = alleEintraege.find(e => e.id === id);
                return vorhanden ? { ...vorhanden, reihenfolge: i } : null;
            })
            .filter(Boolean)
    );

}

// Von den inline onclick-Handlern im gerenderten HTML aus erreichbar
// (bei ES-Modulen sind Top-Level-Funktionen sonst nicht global sichtbar).
function hilfeOeffnen() {
    document.getElementById("hilfeOverlay").classList.remove("hidden");
}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;
window.elementHinzufuegen = elementHinzufuegen;
window.inventarFehlendesHolen = inventarFehlendesHolen;
window.erledigtGeaendert = erledigtGeaendert;
window.elementLoeschen = elementLoeschen;
window.erledigteLoeschen = erledigteLoeschen;
window.elementBearbeitenOeffnen = elementBearbeitenOeffnen;
window.elementTextSpeichern = elementTextSpeichern;
window.filterSetzen = filterSetzen;
window.namePinOeffnen = namePinOeffnen;
window.namePinSpeichern = namePinSpeichern;
window.namePinWaehlen = namePinWaehlen;

init();

if ("serviceWorker" in navigator) {

    navigator.serviceWorker
        .register("./service-worker.js")
        .then(() => {

            console.log("Einkaufsliste Service Worker registriert");

        });

}
