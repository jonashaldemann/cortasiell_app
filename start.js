import { istDemo, liste, zustandText } from "./shared/speicher.js";
import "./shared/zugang.js"; // Anmeldedialog, hängt das Zahnrad ein

// ============================================================
// "Als Nächstes" auf der Startseite: der nächste Kalendereintrag,
// wie viel auf der Einkaufsliste offen ist und das nächste Projekt.
//
// Bewusst nur lesend - die Startseite ändert nichts, sie zeigt nur
// drei Verknüpfungen in die Module. Solange nichts geladen ist,
// bleibt der ganze Abschnitt ausgeblendet, damit die Seite nicht
// mit leeren Karten startet.
// ============================================================

const MONATE_KURZ = [
    "Jan.", "Feb.", "März", "April", "Mai", "Juni",
    "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."
];

const heute = new Date();
heute.setHours(0, 0, 0, 0);

let ereignisse = [];
let einkaeufe = [];
let projekte = [];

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

function heuteId() {
    return `${heute.getFullYear()}-${pad(heute.getMonth() + 1)}-${pad(heute.getDate())}`;
}

function istDatumsId(wert) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(wert || ""));
}

// "19.–23. April 2027" bzw. "23. April 2027", wenn es nur ein Tag ist.
function zeitraumText(vonId, bisId) {

    if (!istDatumsId(vonId)) {
        return "";
    }

    const von = new Date(vonId);
    const bis = istDatumsId(bisId) ? new Date(bisId) : von;

    const vonText = `${von.getUTCDate()}.`;
    const bisText = `${bis.getUTCDate()}. ${MONATE_KURZ[bis.getUTCMonth()]} ${bis.getUTCFullYear()}`;

    if (vonId === bisId) {
        return bisText;
    }

    return von.getUTCMonth() === bis.getUTCMonth() && von.getUTCFullYear() === bis.getUTCFullYear()
        ? `${vonText}–${bisText}`
        : `${vonText} ${MONATE_KURZ[von.getUTCMonth()]} – ${bisText}`;

}

// Das nächste Ereignis ab heute. Vom Projekte-Modul gespiegelte
// Einträge bleiben aussen vor - die stehen schon in der Projektkarte.
function naechstesEreignis() {

    const ab = heuteId();

    return ereignisse
        .filter(e => !e.projektId && !String(e.id).startsWith("projekt-"))
        .filter(e => istDatumsId(e.vonDatum))
        .filter(e => String(e.bisDatum || e.vonDatum) >= ab)
        .sort((a, b) => String(a.vonDatum).localeCompare(String(b.vonDatum)))[0] || null;

}

function naechstesProjekt() {

    const aktive = projekte.filter(p => !p.geloescht);
    const ab = heuteId();

    const mitDatum = aktive
        .filter(p => istDatumsId(p.startDatum) && String(p.endDatum || p.startDatum) >= ab)
        .sort((a, b) => String(a.startDatum).localeCompare(String(b.startDatum)));

    return mitDatum[0]
        || [...aktive].sort((a, b) => (a.reihenfolge ?? 0) - (b.reihenfolge ?? 0))[0]
        || null;

}

function karteHtml(href, rubrik, titel, detail) {

    return `
        <a class="vorschau-karte" href="${href}">
            <span class="rubrik">${escapeHtml(rubrik)}</span>
            <span class="vorschau-titel">${escapeHtml(titel)}</span>
            <span class="vorschau-detail">${escapeHtml(detail)}</span>
        </a>
    `;

}

function render() {

    const bereich = document.getElementById("alsNaechstesBereich");
    const box = document.getElementById("alsNaechstes");

    if (!box) {
        return;
    }

    const karten = [];

    const ereignis = naechstesEreignis();

    if (ereignis) {
        karten.push(karteHtml(
            "./kalender/",
            "Kalender",
            String(ereignis.titel || "").trim() || "(ohne Titel)",
            zeitraumText(ereignis.vonDatum, ereignis.bisDatum)
        ));
    }

    const offene = einkaeufe.filter(e => !e.erledigt);

    if (offene.length > 0) {

        const namen = offene
            .slice(0, 3)
            .map(e => String(e.text || "").trim())
            .filter(Boolean)
            .join(", ");

        karten.push(karteHtml(
            "./einkaufsliste/",
            "Einkaufsliste",
            `${offene.length} offen`,
            offene.length > 3 ? `${namen} …` : namen
        ));

    }

    const projekt = naechstesProjekt();

    if (projekt) {

        const teile = [
            projekt.dauerTage ? `${projekt.dauerTage} Tage` : "",
            projekt.anzahlPersonen ? `${projekt.anzahlPersonen} Personen` : "",
            projekt.status || ""
        ].filter(Boolean);

        karten.push(karteHtml(
            "./projekte/",
            "Projekte",
            String(projekt.titel || "").trim() || "(ohne Titel)",
            teile.join(" · ")
        ));

    }

    box.innerHTML = karten.join("");
    bereich.classList.toggle("hidden", karten.length === 0);

}

function statusAnzeigen(zustand) {

    const box = document.getElementById("fussStatus");

    if (!box) {
        return;
    }

    box.textContent = istDemo() ? zustandText(zustand) : `${zustandText(zustand)} · Nextcloud`;

}

function abonnieren(name, uebernehmen, mitStatus = false) {

    const sammlung = liste(name);

    sammlung.beiAenderung((eintraege, zustand) => {

        uebernehmen(eintraege);

        if (mitStatus) {
            statusAnzeigen(zustand);
        }

        render();

    });

    sammlung.start();

}

function init() {

    abonnieren("ereignisse", e => { ereignisse = e; }, true);
    abonnieren("einkaufsliste", e => { einkaeufe = e; });
    abonnieren("projekte", e => { projekte = e; });

}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
