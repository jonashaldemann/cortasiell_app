import { liste, jetzt } from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { verschiebbarMachen } from "../shared/drag-reorder.js";

const NAME_STICKY_KEY = "cortasiell_notizen_name";

let notizen = []; // [{ id, text, name, erstelltAm, reihenfolge }]
let bearbeitetesId = null;

// Ältere Notizen haben noch kein "reihenfolge"-Feld (kam erst mit dem
// Verschieben-Feature dazu). Fehlt es, fällt sortieren unten auf die
// bisherige erstelltAm-Reihenfolge zurück; einmalig wird es dann für
// alle aktiven Notizen nachgetragen, danach ist jede Notiz normal per
// Griff verschiebbar.
let reihenfolgeBackfillLaeuft = false;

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

    papierkorbBox.innerHTML = papierkorb.length === 0
        ? ""
        : `
            <h2 class="papierkorb-kopf">Papierkorb</h2>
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
            <textarea class="notiz-bearbeiten-feld" rows="4">${escapeHtml(n.text)}</textarea>
            <button class="notiz-speichern-button" onclick="window.notizTextSpeichern('${n.id}')">Speichern</button>
        `
        : `<p class="notiz-text" ${istPapierkorb ? "" : `onclick="window.notizBearbeitenOeffnen('${n.id}')"`}>${escapeHtml(n.text)}</p>`;

    // Während dem Bearbeiten kein ✕ - sonst löscht ein Fehlklick mitten im
    // Formulieren gleich die ganze Notiz.
    const aktionen = istPapierkorb
        ? `
            <button class="row-action" onclick="window.notizWiederherstellen('${n.id}')" title="Wiederherstellen">↺</button>
            <button class="row-action" onclick="window.notizEndgueltigLoeschen('${n.id}')" title="Endgültig löschen">🗑</button>
        `
        : (wirdBearbeitet ? "" : `<button class="row-action" onclick="window.notizLoeschen('${n.id}')" title="Löschen">✕</button>`);

    const griff = istPapierkorb
        ? `<div class="notiz-griff unsichtbar"></div>`
        : `<div class="notiz-griff" title="Zum Verschieben ziehen">⠿</div>`;

    return `
        <div class="notiz-kachel${istPapierkorb ? " papierkorb" : ""}" data-id="${n.id}">
            <div class="notiz-kachel-kopf">
                ${griff}
                <div class="notiz-kachel-aktionen">${aktionen}</div>
            </div>
            ${inhalt}
            ${n.name ? `<div class="notiz-autor">– ${escapeHtml(n.name)}</div>` : ""}
        </div>
    `;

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

init();

if ("serviceWorker" in navigator) {

    navigator.serviceWorker
        .register("./service-worker.js")
        .then(() => {

            console.log("Notizen Service Worker registriert");

        });

}
