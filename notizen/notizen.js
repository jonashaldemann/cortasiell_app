import { liste, jetzt } from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { verschiebbarMachen } from "../shared/drag-reorder.js";

const NAME_STICKY_KEY = "cortasiell_notizen_name";

let notizen = []; // [{ id, text, name, erstelltAm, reihenfolge }]
let bearbeitetesId = null;
let papierkorbOffen = false;

// Ältere Notizen haben noch kein "reihenfolge"-Feld (kam erst mit dem
// Verschieben-Feature dazu). Fehlt es, fällt sortieren unten auf die
// bisherige erstelltAm-Reihenfolge zurück; einmalig wird es dann für
// alle aktiven Notizen nachgetragen, danach ist jede Notiz normal per
// Griff verschiebbar.
let reihenfolgeBackfillLaeuft = false;

// Linien-Icons aus shared/icons.svg (siehe shared/theme.css, .ic).
const ICONS_URL = new URL("../shared/icons.svg", import.meta.url).href;

function icon(name, klasse = "ic ic-klein") {
    return `<svg class="${klasse}"><use href="${ICONS_URL}#${name}"></use></svg>`;
}

function datumKurz(iso) {

    const d = new Date(iso);

    if (Number.isNaN(d.getTime())) {
        return "";
    }

    const pad = n => String(n).padStart(2, "0");

    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;

}

function escapeHtml(text) {

    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

}

let notizenDrag;
let notizSammlung = null;

function init() {

    notizenDrag = verschiebbarMachen({
        container: document.getElementById("notizenListe"),
        itemSelector: ".notiz-kachel",
        griffSelector: ".notiz-griff",
        onDrop: notizReihenfolgeGespeichert
    });

    notizSammlung = liste("notizen");

    notizSammlung.beiAenderung(eintraege => {

        notizen = [...eintraege].sort((a, b) =>
            String(b.erstelltAm || "").localeCompare(String(a.erstelltAm || ""))
        );

        // Ein Snapshot-Update, das genau während einer Ziehgeste eintrifft,
        // würde die Liste per innerHTML ersetzen und damit den Knoten unter
        // dem Zeiger zerstören - deshalb während des Verschiebens zurück-
        // stellen; sobald es endet, kommt ohnehin ein weiteres Update.
        if (!notizenDrag.istAktiv()) {
            render();
        }

    });

    notizSammlung.start();

    document.getElementById("neueNotizName").value = localStorage.getItem(NAME_STICKY_KEY) || "";

}

function vergleicheReihenfolge(a, b) {
    const ra = typeof a.reihenfolge === "number" ? a.reihenfolge : 0;
    const rb = typeof b.reihenfolge === "number" ? b.reihenfolge : 0;
    return ra - rb;
}

function render() {

    const box = document.getElementById("notizenListe");
    const papierkorbBox = document.getElementById("notizenPapierkorb");

    const aktive = notizen.filter(n => !n.geloescht).sort(vergleicheReihenfolge);
    const papierkorb = notizen.filter(n => n.geloescht);

    box.innerHTML = aktive.length === 0
        ? `<p class="hinweis-text">Noch keine Notizen vorhanden.</p>`
        : aktive.map(n => renderNotiz(n)).join("");

    const untertitel = document.getElementById("notizUntertitel");

    if (untertitel) {
        untertitel.textContent = aktive.length === 1
            ? "1 Notiz"
            : `${aktive.length} Notizen`;
    }

    // Der Papierkorb steckt hinter einem dezenten Link oben rechts.
    const knopf = document.getElementById("papierkorbKnopf");

    knopf.classList.toggle("hidden", papierkorb.length === 0);
    document.getElementById("papierkorbText").textContent = `Papierkorb · ${papierkorb.length}`;

    if (papierkorb.length === 0) {
        papierkorbOffen = false;
    }

    papierkorbBox.classList.toggle("hidden", !papierkorbOffen || papierkorb.length === 0);

    papierkorbBox.innerHTML = papierkorb.length === 0
        ? ""
        : `
            <h2 class="rubrik papierkorb-kopf">Papierkorb</h2>
            <div class="notizen-liste">
                ${papierkorb.map(n => renderNotiz(n)).join("")}
            </div>
        `;

    backfillReihenfolgeFallsNoetig(aktive);

}

async function backfillReihenfolgeFallsNoetig(aktive) {

    if (reihenfolgeBackfillLaeuft || aktive.every(n => typeof n.reihenfolge === "number")) {
        return;
    }

    reihenfolgeBackfillLaeuft = true;

    notizSammlung.setzenMehrere(aktive.map((n, i) => ({ ...n, reihenfolge: i })));

    reihenfolgeBackfillLaeuft = false;

}

function renderNotiz(n) {

    const istPapierkorb = !!n.geloescht;
    const wirdBearbeitet = !istPapierkorb && bearbeitetesId === n.id;

    const inhalt = wirdBearbeitet
        ? `
            <textarea class="notiz-bearbeiten-feld" rows="5">${escapeHtml(n.text)}</textarea>
            <button class="primaer notiz-speichern-button" onclick="window.notizTextSpeichern('${n.id}')">Speichern</button>
        `
        : `<p class="notiz-text" ${istPapierkorb ? "" : `onclick="window.notizBearbeitenOeffnen('${n.id}')"`}>${notizTextHtml(n.text)}</p>`;

    // Während dem Bearbeiten kein Löschen - sonst entfernt ein Fehlklick
    // mitten im Formulieren gleich die ganze Notiz.
    const aktionen = istPapierkorb
        ? `
            <button class="row-action" onclick="window.notizWiederherstellen('${n.id}')" title="Wiederherstellen">${icon("von-vorne")}</button>
            <button class="row-action" onclick="window.notizEndgueltigLoeschen('${n.id}')" title="Endgültig löschen">${icon("papierkorb")}</button>
        `
        : (wirdBearbeitet ? "" : `<button class="row-action" onclick="window.notizLoeschen('${n.id}')" title="Löschen">${icon("papierkorb")}</button>`);

    const griff = istPapierkorb
        ? ""
        : `<div class="notiz-griff" title="Zum Verschieben ziehen">${icon("griff")}</div>`;

    const meta = [n.name, datumKurz(n.erstelltAm)].filter(Boolean).join(" · ");

    return `
        <div class="notiz-kachel${istPapierkorb ? " papierkorb" : ""}" data-id="${n.id}">
            ${inhalt}
            <div class="notiz-fuss">
                <span class="notiz-meta">${escapeHtml(meta)}</span>
                <div class="notiz-kachel-aktionen">${aktionen}${griff}</div>
            </div>
        </div>
    `;

}

// Die erste Zeile trägt die Notiz - sie wird als Titel gesetzt, der Rest
// bleibt Fliesstext.
function notizTextHtml(text) {

    const zeilen = String(text ?? "").split("\n");
    const titel = zeilen.shift() ?? "";
    const rest = zeilen.join("\n");

    return `<span class="notiz-titelzeile">${escapeHtml(titel)}</span>` +
        (rest.trim() ? `<span class="notiz-rest">${escapeHtml(rest)}</span>` : "");

}

function notizReihenfolgeGespeichert(neueReihenfolge) {

    notizSammlung.setzenMehrere(
        neueReihenfolge
            .map((id, i) => {
                const vorhanden = notizen.find(n => n.id === id);
                return vorhanden ? { ...vorhanden, reihenfolge: i } : null;
            })
            .filter(Boolean)
    );

    notizen.sort((a, b) => neueReihenfolge.indexOf(a.id) - neueReihenfolge.indexOf(b.id));

}

function notizNameGeaendert() {
    const name = document.getElementById("neueNotizName").value.trim();
    localStorage.setItem(NAME_STICKY_KEY, name);
}

function notizHinzufuegen() {

    const textFeld = document.getElementById("neueNotizText");
    const nameFeld = document.getElementById("neueNotizName");

    const text = textFeld.value.trim();
    if (!text) {
        return;
    }

    const name = nameFeld.value.trim();
    localStorage.setItem(NAME_STICKY_KEY, name);

    // Neue Notiz kommt zuoberst an - gleiche Position wie bisher durch
    // erstelltAm-desc, nur jetzt über reihenfolge gesteuert.
    const kleinsteReihenfolge = notizen
        .filter(n => !n.geloescht && typeof n.reihenfolge === "number")
        .reduce((min, n) => Math.min(min, n.reihenfolge), 0);

    notizSammlung.setzen({
        text,
        name,
        erstelltAm: jetzt(),
        reihenfolge: kleinsteReihenfolge - 1
    });

    textFeld.value = "";
    textFeld.focus();

}

function notizBearbeitenOeffnen(id) {
    bearbeitetesId = id;
    render();
    document.querySelector(".notiz-bearbeiten-feld")?.focus();
}

async function notizTextSpeichern(id) {

    const feld = document.querySelector(".notiz-bearbeiten-feld");
    const text = feld ? feld.value.trim() : "";

    if (text) {
        notizSammlung.aendern(id, { text });
    }

    bearbeitetesId = null;
    render();

}

function notizLoeschen(id) {

    if (!confirm("Notiz wirklich löschen?")) {
        return;
    }

    notizSammlung.aendern(id, { geloescht: true });

}

function notizWiederherstellen(id) {
    notizSammlung.aendern(id, { geloescht: false });
}

function notizEndgueltigLoeschen(id) {

    if (!confirm("Notiz endgültig löschen? Das kann nicht rückgängig gemacht werden.")) {
        return;
    }

    notizSammlung.loeschen(id);

}

function papierkorbUmschalten() {
    papierkorbOffen = !papierkorbOffen;
    render();
}

// Auf dem Handy liegt die Eingabe hinter dem runden +-Knopf.
function eingabeUmschalten() {

    const box = document.getElementById("neueNotiz");

    box.classList.toggle("offen");

    if (box.classList.contains("offen")) {
        document.getElementById("neueNotizText").focus();
    }

}

function hilfeOeffnen() {
    document.getElementById("hilfeOverlay").classList.remove("hidden");
}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

window.notizNameGeaendert = notizNameGeaendert;
window.notizHinzufuegen = notizHinzufuegen;
window.notizBearbeitenOeffnen = notizBearbeitenOeffnen;
window.notizTextSpeichern = notizTextSpeichern;
window.notizLoeschen = notizLoeschen;
window.notizWiederherstellen = notizWiederherstellen;
window.notizEndgueltigLoeschen = notizEndgueltigLoeschen;
window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;
window.papierkorbUmschalten = papierkorbUmschalten;
window.eingabeUmschalten = eingabeUmschalten;

init();

if ("serviceWorker" in navigator) {

    navigator.serviceWorker
        .register("./service-worker.js")
        .then(() => {

            console.log("Notizen Service Worker registriert");

        });

}
