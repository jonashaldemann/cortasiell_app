import {
    anhangHochladen,
    anhangHolen,
    anhangLoeschen,
    liste,
    neueId,
    jetzt
} from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { exportProjektPdf } from "./projekte-pdf.js";
import { verschiebbarMachen } from "../shared/drag-reorder.js";

// Anhänge liegen neu auf der Nextcloud, im selben freigegebenen Ordner
// wie die Daten (anhaenge/<projektId>/…, siehe shared/speicher.js). Damit
// sind sie im TimeMachine-Backup und nur für Angemeldete lesbar.
//
// Die alte Ablage war Google Drive, über ein eigenes Apps-Script-
// Deployment (projekte/apps_script.js) und mit "jeder, der den Link
// hat". Projekte, die noch nicht umgezogen sind, tragen weiterhin
// dateiUrl/dateiId - die zeigt die App weiter an, und beim Ersetzen
// oder Löschen räumt sie die Datei in Drive mit weg. Sobald
// werkzeuge/drive-zu-nextcloud.py durchgelaufen ist, braucht es das
// Apps Script nicht mehr.
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwpCECtC282-VaSjWgXqpPjqvn8l36jXzl6TPLjU8oFa45t5WiV5DNTSlEBOZ9sw-XG/exec";

// Der Weg über WebDAV kennt die Base64-Aufblähung und die Apps-Script-
// Grenzen nicht mehr - 8 MB waren deren Limit, nicht unseres.
const MAX_DATEIGROESSE = 25 * 1024 * 1024; // 25 MB

// Die Status tragen in den gespeicherten Daten (konfiguration.json) seit
// jeher Farbnamen wie "--oliv-dunkel". Seit dem Umbau auf die eine
// Farbe (siehe shared/farbpalette.css) stehen diese Namen nicht mehr für
// Farben, sondern für Tonstufen: gefüllt, getönt, Kontur, gestrichelt,
// leicht. Die gespeicherten Werte bleiben damit unverändert gültig.
const FARB_VORSCHLAEGE = ["--oliv-dunkel", "--rot-dunkel", "--navy-dunkel", "--anthrazit-dunkel", "--gold-dunkel"];

const TONSTUFEN = {
    "--oliv-dunkel": "gefuellt",
    "--rot-dunkel": "getoent",
    "--navy-dunkel": "kontur",
    "--anthrazit-dunkel": "gestrichelt",
    "--gold-dunkel": "leicht"
};

// Linien-Icons aus shared/icons.svg (siehe shared/theme.css, .ic).
const ICONS_URL = new URL("../shared/icons.svg", import.meta.url).href;

function icon(name, klasse = "ic ic-klein") {
    return `<svg class="${klasse}"><use href="${ICONS_URL}#${name}"></use></svg>`;
}

const STANDARD_STATUS = [
    { name: "Entwurf", farbe: "--oliv-dunkel" },
    { name: "zu Besprechen", farbe: "--rot-dunkel" },
    { name: "Beschlossen", farbe: "--navy-dunkel" }
];

let projekte = []; // [{ id, titel, ..., reihenfolge }], sortiert
let statusOptionen = STANDARD_STATUS.slice(); // [{ name, farbe }]

let bearbeitetesProjektId = null; // null = neues Projekt wird angelegt
let checklisteEntwurf = [];
let kostenEntwurf = []; // [{ _uid, position, anzahl, chfProAnzahl, chfTotal }], Arbeitskopie im Editor
let ausgewaehlteDatei = null;
let dateiEntfernen = false;

let statusConfigEntwurf = []; // [{ name, farbe }], Arbeitskopie im Overlay

let statusZiehElement = null;
let statusDropErfolgreich = false;

let kostenUidZaehler = 0;
let kostenZiehElement = null;
let kostenDropErfolgreich = false;

let weblinksEntwurf = []; // [{ _uid, label, url }], Arbeitskopie im Editor
let weblinkUidZaehler = 0;

// Ältere Daten hatten `optionen` als reines String-Array – hier auf das
// neue { name, farbe }-Format anheben, damit bestehende Status (z.B. ein
// schon angelegter "Langfristig") nicht verloren gehen.
function statusOptionenNormalisieren(rohOptionen) {

    return rohOptionen.map((eintrag, i) => {

        if (typeof eintrag === "string") {
            return { name: eintrag, farbe: FARB_VORSCHLAEGE[i % FARB_VORSCHLAEGE.length] };
        }

        return eintrag;

    });

}

function escapeHtml(text) {

    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

}

function formatChf(zahl) {
    return "CHF " + Number(zahl || 0).toLocaleString("de-CH");
}

// Alte Datei in Google Drive wegräumen. Best effort - ein Fehlschlag
// hier soll das eigentliche Speichern nicht blockieren.
function driveDateiLoeschen(dateiId) {

    fetch(APPS_SCRIPT_URL, {
        method: "POST",
        body: JSON.stringify({ aktion: "loeschen", dateiId })
    }).catch(() => {});

}

// Den bisherigen Anhang eines Projekts entfernen - egal, ob er schon
// auf der Nextcloud liegt oder noch in Drive.
async function alterAnhangWeg(projekt) {

    if (projekt?.dateiPfad) {

        try {
            await anhangLoeschen(projekt.dateiPfad);
        } catch (fehler) {
            console.warn("Alter Anhang blieb liegen:", fehler);
        }

        return;

    }

    if (projekt?.dateiId) {
        driveDateiLoeschen(projekt.dateiId);
    }

}

// Anhang öffnen. Auf der Nextcloud gibt es keine öffentliche Adresse -
// die Datei wird mit den Zugangsdaten geholt und als blob: geöffnet.
async function anhangOeffnen(projektId) {

    const projekt = projekte.find(p => p.id === projektId);

    if (!projekt?.dateiPfad) {
        return;
    }

    // Das Fenster muss im Moment des Klicks aufgehen, sonst hält der
    // Popup-Blocker es auf; der Inhalt kommt erst nach dem Laden.
    const fenster = window.open("", "_blank");

    try {

        const blob = await anhangHolen(projekt.dateiPfad);

        // Bewusst ohne revokeObjectURL: der neue Tab zeigt die Adresse
        // noch an, ein Widerruf würde ihn beim Neuladen leer lassen.
        const adresse = URL.createObjectURL(blob);

        if (fenster) {
            fenster.location.href = adresse;
            return;
        }

        const link = document.createElement("a");
        link.href = adresse;
        link.download = projekt.dateiName || "anhang";
        link.click();

    } catch (fehler) {

        fenster?.close();

        alert(fehler.message === "ANMELDUNG"
            ? "Für Anhänge braucht es die Anmeldung an der Nextcloud (Zahnrad oben)."
            : fehler.message === "NICHT_GEFUNDEN"
                ? "Die Datei liegt nicht mehr auf der Nextcloud."
                : "Anhang konnte nicht geöffnet werden: " + fehler.message);

    }

}

// Anhang als Knopf (Nextcloud) oder Link (noch in Drive).
function anhangHtml(projekt, inhalt) {

    if (projekt.dateiPfad) {
        return `<button type="button" class="row-action" title="${escapeHtml(projekt.dateiName || "Datei")}"
                        onclick="event.stopPropagation(); window.anhangOeffnen('${projekt.id}')">${inhalt}</button>`;
    }

    if (projekt.dateiUrl) {
        return `<a href="${escapeHtml(projekt.dateiUrl)}" target="_blank" rel="noopener"
                   title="${escapeHtml(projekt.dateiName || "Datei")} (noch in Google Drive)"
                   onclick="event.stopPropagation()">${inhalt}</a>`;
    }

    return "";

}

let projekteDrag;
let projektSammlung = null;
let konfigSammlung = null;
let ereignisSammlung = null;

function init() {

    projekteDrag = verschiebbarMachen({
        container: document.getElementById("projekteListe"),
        itemSelector: ".projekt-karte",
        griffSelector: ".karte-griff",
        onDrop: projektReihenfolgeGespeichert
    });

    projektSammlung = liste("projekte");

    projektSammlung.beiAenderung(eintraege => {

        projekte = [...eintraege].sort((a, b) => (a.reihenfolge ?? 0) - (b.reihenfolge ?? 0));

        // Ein Abgleich, der genau während einer Ziehgeste eintrifft, würde
        // die Liste per innerHTML ersetzen und damit den Knoten unter dem
        // Zeiger zerstören - deshalb während des Verschiebens zurück-
        // stellen; danach wird ohnehin neu gezeichnet.
        if (!projekteDrag.istAktiv()) {
            renderListe();
        }

    });

    konfigSammlung = liste("konfiguration");

    konfigSammlung.beiAenderung(eintraege => {

        const werte = eintraege.find(e => e.id === "projektStatus")?.werte;

        statusOptionen = Array.isArray(werte) && werte.length
            ? statusOptionenNormalisieren(werte)
            : STANDARD_STATUS.slice();

        if (!projekteDrag.istAktiv()) {
            renderListe();
        }

        if (!document.getElementById("editorOverlay").classList.contains("hidden")) {
            renderStatusSelect(document.getElementById("inputStatus"), aktuellerBearbeiteterStatus());
        }

    });

    ereignisSammlung = liste("ereignisse");

    projektSammlung.start();
    konfigSammlung.start();
    ereignisSammlung.start();

}

function aktuellerBearbeiteterStatus() {
    const projekt = projekte.find(p => p.id === bearbeitetesProjektId);
    return projekt?.status || statusOptionen[0]?.name;
}

function renderStatusSelect(selectEl, ausgewaehlt) {

    selectEl.innerHTML = statusOptionen
        .map(s => `<option value="${escapeHtml(s.name)}" ${s.name === ausgewaehlt ? "selected" : ""}>${escapeHtml(s.name)}</option>`)
        .join("");

}

// Tonstufe kommt aus der (manuell in den Einstellungen zugewiesenen)
// Status-Konfiguration; falls ein Projekt einen Status trägt, der dort
// nicht mehr existiert (z.B. gelöscht), neutraler Rückfall.
function tonstufeFuerStatus(status) {

    const eintrag = statusOptionen.find(s => s.name === status);

    return TONSTUFEN[eintrag ? eintrag.farbe : "--anthrazit-dunkel"] || "kontur";

}

function renderListe() {

    const box = document.getElementById("projekteListe");
    const papierkorbBox = document.getElementById("projektePapierkorb");

    const aktive = projekte.filter(p => !p.geloescht);
    const papierkorb = projekte.filter(p => p.geloescht);

    box.innerHTML = aktive.length === 0
        ? `<p class="pr-leer">Noch keine Projekte vorhanden.</p>`
        : aktive.map(p => renderProjektKarte(p)).join("");

    papierkorbBox.innerHTML = papierkorb.length === 0
        ? ""
        : `
            <h2 class="rubrik papierkorb-kopf">Papierkorb</h2>
            <div class="karte projekte-liste">
                ${papierkorb.map(p => renderProjektKarte(p, true)).join("")}
            </div>
        `;

}

function renderProjektKarte(p, istPapierkorb) {

    if (istPapierkorb) {

        return `
            <div class="projekt-karte karte-zeile papierkorb">
                <h3 class="karte-titel">${escapeHtml(p.titel)}</h3>
                <p class="karte-beschreibung">${escapeHtml(p.beschreibung)}</p>
                <div class="karte-papierkorb-aktionen">
                    <button class="row-action" onclick="window.projektWiederherstellen('${p.id}')" title="Wiederherstellen">${icon("von-vorne")}</button>
                    <button class="row-action" onclick="window.projektEndgueltigLoeschen('${p.id}')" title="Endgültig löschen">${icon("papierkorb")}</button>
                </div>
            </div>
        `;

    }

    return `
        <div class="projekt-karte karte-zeile"
            data-id="${p.id}"
            onclick="window.projektBearbeiten('${p.id}')"
        >
            <div class="karte-griff" title="Zum Verschieben ziehen">${icon("griff")}</div>
            <h3 class="karte-titel">${escapeHtml(p.titel)}</h3>
            <p class="karte-beschreibung">${escapeHtml(p.beschreibung)}</p>
            <div class="karte-verantwortlich">${escapeHtml(p.verantwortlich)}</div>
            <div class="karte-personen">${p.anzahlPersonen ? p.anzahlPersonen : ""}</div>
            <div class="karte-tage">${p.dauerTage ? p.dauerTage + " Tage" : ""}</div>
            <div class="karte-kosten">${p.kosten ? formatChf(p.kosten) : ""}</div>
            <div class="karte-datei">${anhangHtml(p, icon("link"))}</div>
            <select class="karte-status ${tonstufeFuerStatus(p.status)}" onclick="event.stopPropagation()" onchange="window.statusInZeileGeaendert('${p.id}', this.value)">
                ${statusOptionen.map(s => `<option value="${escapeHtml(s.name)}" ${s.name === p.status ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}
            </select>
            <button class="row-action karte-drucken" onclick="event.stopPropagation(); window.projektDrucken('${p.id}')" title="Als PDF drucken">${icon("herunterladen")}</button>
            <button class="row-action" onclick="event.stopPropagation(); window.projektLoeschen('${p.id}')" title="Löschen">${icon("papierkorb")}</button>
        </div>
    `;

}

// Verschieben per Griff - siehe shared/drag-reorder.js (Pointer Events statt

// Verschieben per Griff - siehe shared/drag-reorder.js (Pointer Events statt
// nativer HTML5-Drag&Drop-API, damit es auch auf dem Handy funktioniert).
function projektReihenfolgeGespeichert(neueReihenfolge) {

    projektSammlung.setzenMehrere(
        neueReihenfolge
            .map((id, i) => {
                const vorhanden = projekte.find(p => p.id === id);
                return vorhanden ? { ...vorhanden, reihenfolge: i } : null;
            })
            .filter(Boolean)
    );

    // Lokalen Cache bis zum nächsten Snapshot schon konsistent halten.
    projekte.sort((a, b) => neueReihenfolge.indexOf(a.id) - neueReihenfolge.indexOf(b.id));

}

function statusInZeileGeaendert(id, neuerStatus) {
    projektSammlung.aendern(id, { status: neuerStatus });
}

// --- Editor ---

function neuesProjekt() {

    bearbeitetesProjektId = null;
    checklisteEntwurf = [];
    kostenEntwurf = [];
    weblinksEntwurf = [];
    ausgewaehlteDatei = null;
    dateiEntfernen = false;

    document.getElementById("editorTitel").textContent = "Neues Projekt";
    document.getElementById("inputTitel").value = "";
    document.getElementById("inputBeschreibung").value = "";
    document.getElementById("inputVerantwortlich").value = "";
    document.getElementById("inputAnzahlPersonen").value = "";
    document.getElementById("inputDauerTage").value = "";
    document.getElementById("inputStartDatum").value = "";
    document.getElementById("inputEndDatum").value = "";
    document.getElementById("inputVerschiebeStart").value = "";
    document.getElementById("inputVerschiebeEnde").value = "";
    document.getElementById("inputDatei").value = "";

    renderStatusSelect(document.getElementById("inputStatus"), statusOptionen[0]?.name);
    renderChecklisteEditor();
    renderKostenEditor();
    renderWeblinksEditor();
    renderDateiAnzeige(null);

    document.getElementById("editorOverlay").classList.remove("hidden");

}

function projektBearbeiten(id) {

    const projekt = projekte.find(p => p.id === id);
    if (!projekt) {
        return;
    }

    bearbeitetesProjektId = id;
    checklisteEntwurf = (projekt.checkliste || []).map(p => ({ ...p }));
    kostenEntwurf = (projekt.kostenpositionen || []).map(p => ({ ...p, _uid: neueKostenUid() }));
    weblinksEntwurf = (projekt.weblinks || []).map(w => ({ ...w, _uid: neuerWeblinkUid() }));
    ausgewaehlteDatei = null;
    dateiEntfernen = false;

    document.getElementById("editorTitel").textContent = "Projekt bearbeiten";
    document.getElementById("inputTitel").value = projekt.titel || "";
    document.getElementById("inputBeschreibung").value = projekt.beschreibung || "";
    document.getElementById("inputVerantwortlich").value = projekt.verantwortlich || "";
    document.getElementById("inputAnzahlPersonen").value = projekt.anzahlPersonen ?? "";
    document.getElementById("inputDauerTage").value = projekt.dauerTage ?? "";
    document.getElementById("inputStartDatum").value = projekt.startDatum || "";
    document.getElementById("inputEndDatum").value = projekt.endDatum || "";
    document.getElementById("inputVerschiebeStart").value = projekt.verschiebeStart || "";
    document.getElementById("inputVerschiebeEnde").value = projekt.verschiebeEnde || "";
    document.getElementById("inputDatei").value = "";

    renderStatusSelect(document.getElementById("inputStatus"), projekt.status);
    renderChecklisteEditor();
    renderKostenEditor();
    renderWeblinksEditor();
    renderDateiAnzeige(projekt);

    document.getElementById("editorOverlay").classList.remove("hidden");

}

function schliesseEditor() {
    document.getElementById("editorOverlay").classList.add("hidden");
}

function renderChecklisteEditor() {

    document.getElementById("checklisteListe").innerHTML = checklisteEntwurf.map((punkt, i) => `
        <div class="checkliste-zeile">
            <input type="checkbox" ${punkt.erledigt ? "checked" : ""} onchange="window.checklistePunktGeaendert(${i}, 'erledigt', this.checked)">
            <input type="text" value="${escapeHtml(punkt.text)}" placeholder="Abklärung" oninput="window.checklistePunktGeaendert(${i}, 'text', this.value)">
            <button type="button" class="entfernen-button" onclick="window.checklistePunktEntfernen(${i})">✕</button>
        </div>
    `).join("");

}

function checklistePunktHinzufuegen() {
    checklisteEntwurf.push({ text: "", erledigt: false });
    renderChecklisteEditor();
    const felder = document.querySelectorAll("#checklisteListe input[type=text]");
    felder[felder.length - 1]?.focus();
}

function checklistePunktGeaendert(index, feld, wert) {
    checklisteEntwurf[index][feld] = wert;
}

function checklistePunktEntfernen(index) {
    checklisteEntwurf.splice(index, 1);
    renderChecklisteEditor();
}

// --- Kosten-Positionen ---

function neueKostenUid() {
    return "k" + (kostenUidZaehler++);
}

// Effektives Total einer Zeile: bei gesetzter Anzahl berechnet
// (Anzahl x CHF pro Anzahl), sonst der manuell eingetragene Totalwert
// (z.B. für Pauschalpositionen ohne saubere Stückzahl).
function kostenpositionZeileTotal(pos) {

    const anzahl = Number(pos.anzahl) || 0;

    if (anzahl > 0) {
        return anzahl * (Number(pos.chfProAnzahl) || 0);
    }

    return Number(pos.chfTotal) || 0;

}

function kostenGesamtTotal() {
    return kostenEntwurf.reduce((summe, pos) => summe + kostenpositionZeileTotal(pos), 0);
}

function kostenTotalAnzeigeAktualisieren() {
    document.getElementById("kostenTotalAnzeige").textContent = formatChf(kostenGesamtTotal());
}

function renderKostenEditor() {

    document.getElementById("kostenListe").innerHTML = kostenEntwurf.map(pos => {

        const hatAnzahl = Number(pos.anzahl) > 0;
        const total = kostenpositionZeileTotal(pos);

        return `
            <div class="kosten-zeile"
                draggable="true"
                data-uid="${pos._uid}"
                ondragstart="window.kostenDragStart(event)"
                ondragover="window.kostenDragOver(event)"
                ondrop="window.kostenDragDrop(event)"
                ondragend="window.kostenDragEnd(event)"
            >
                <div class="karte-griff" title="Zum Verschieben ziehen">⠿</div>
                <input type="text" value="${escapeHtml(pos.position)}" placeholder="Position" oninput="window.kostenpositionGeaendert('${pos._uid}', 'position', this.value)">
                <input type="number" class="kosten-anzahl" min="0" step="1" value="${pos.anzahl ?? ""}" placeholder="–" oninput="window.kostenpositionGeaendert('${pos._uid}', 'anzahl', this.value)">
                <input type="number" class="kosten-preis" min="0" step="0.05" value="${pos.chfProAnzahl ?? ""}" placeholder="–" ${hatAnzahl ? "" : "disabled"} oninput="window.kostenpositionGeaendert('${pos._uid}', 'chfProAnzahl', this.value)">
                <input type="number" class="kosten-total" min="0" step="0.05" value="${hatAnzahl ? total : (pos.chfTotal ?? "")}" placeholder="–" ${hatAnzahl ? "disabled" : ""} oninput="window.kostenpositionGeaendert('${pos._uid}', 'chfTotal', this.value)">
                <button type="button" class="entfernen-button" onclick="window.kostenpositionEntfernen('${pos._uid}')">✕</button>
            </div>
        `;

    }).join("");

    kostenTotalAnzeigeAktualisieren();

}

function kostenpositionHinzufuegen() {
    kostenEntwurf.push({ _uid: neueKostenUid(), position: "", anzahl: "", chfProAnzahl: "", chfTotal: "" });
    renderKostenEditor();
    const felder = document.querySelectorAll("#kostenListe .kosten-zeile input[type=text]");
    felder[felder.length - 1]?.focus();
}

// Bewusst KEIN volles Re-Render bei jedem Tastendruck (würde den Fokus
// aus dem gerade getippten Feld werfen, siehe Kalender-Feedback zu einem
// ähnlichen Problem) – nur wenn sich Anzahl/Preis ändern, muss die
// Total-Spalte derselben Zeile live nachgeführt werden.
function kostenpositionGeaendert(uid, feld, wert) {

    const pos = kostenEntwurf.find(p => p._uid === uid);

    if (!pos) {
        return;
    }

    pos[feld] = wert;

    if (feld === "position") {
        return; // reine Beschriftung, wirkt sich auf keine andere Anzeige aus
    }

    if (feld === "chfTotal") {
        kostenTotalAnzeigeAktualisieren(); // manuelles Total dieser Zeile fliesst nur ins Gesamt-Total ein
        return;
    }

    kostenZeileAktualisieren(uid); // aktualisiert die Zeile selbst UND (über kostenTotalAnzeigeAktualisieren) das Gesamt-Total

}

function kostenZeileAktualisieren(uid) {

    const pos = kostenEntwurf.find(p => p._uid === uid);
    const zeile = document.querySelector(`.kosten-zeile[data-uid="${uid}"]`);

    if (!pos || !zeile) {
        return;
    }

    const hatAnzahl = Number(pos.anzahl) > 0;
    const preisFeld = zeile.querySelector(".kosten-preis");
    const totalFeld = zeile.querySelector(".kosten-total");

    preisFeld.disabled = !hatAnzahl;
    totalFeld.disabled = hatAnzahl;

    if (hatAnzahl) {
        totalFeld.value = kostenpositionZeileTotal(pos);
    }

    kostenTotalAnzeigeAktualisieren();

}

function kostenpositionEntfernen(uid) {
    kostenEntwurf = kostenEntwurf.filter(p => p._uid !== uid);
    renderKostenEditor();
}

// Gleiche Live-Verschiebe-Technik wie bei den Projekte-Karten/der
// Status-Liste (siehe dragStart/dragOver dort).
function kostenZeilenElemente() {
    return [...document.querySelectorAll("#kostenListe .kosten-zeile")];
}

function kostenDragStart(event) {
    kostenZiehElement = event.currentTarget;
    kostenDropErfolgreich = false;
    event.dataTransfer.effectAllowed = "move";
    event.currentTarget.classList.add("dragging");
}

function kostenDragOver(event) {

    event.preventDefault();

    if (!kostenZiehElement) {
        return;
    }

    const zielEl = event.currentTarget;
    if (zielEl === kostenZiehElement) {
        return;
    }

    const rect = zielEl.getBoundingClientRect();
    const nachUnten = (event.clientY - rect.top) > rect.height / 2;

    if (nachUnten) {
        zielEl.after(kostenZiehElement);
    } else {
        zielEl.before(kostenZiehElement);
    }

}

function kostenDragDrop(event) {

    event.preventDefault();
    event.stopPropagation();

    if (!kostenZiehElement) {
        return;
    }

    kostenDropErfolgreich = true;

    const neueReihenfolge = kostenZeilenElemente().map(el => el.dataset.uid);
    kostenEntwurf.sort((a, b) => neueReihenfolge.indexOf(a._uid) - neueReihenfolge.indexOf(b._uid));

}

function kostenDragEnd(event) {

    event.currentTarget.classList.remove("dragging");

    if (!kostenDropErfolgreich && kostenZiehElement) {
        renderKostenEditor(); // Drag abgebrochen -> ursprüngliche Reihenfolge wiederherstellen
    }

    kostenZiehElement = null;

}

// --- Weblinks ---
//
// Jeder Weblink ist entweder noch unvollständig (zwei Eingabefelder,
// per Enter oder Wegklicken bestätigt) oder - sobald Beschriftung UND URL
// ausgefüllt sind - ein normaler Link-Button, der den Link in einem neuen
// Tab öffnet (zum Entfernen gibt es den ✕-Button, ein erneutes Bearbeiten
// ist bewusst nicht vorgesehen).

function neuerWeblinkUid() {
    return "w" + (weblinkUidZaehler++);
}

function weblinkIstUnvollstaendig(w) {
    return !(w.label.trim() && w.url.trim());
}

function renderWeblinksEditor() {

    document.getElementById("weblinksListe").innerHTML = weblinksEntwurf.map(w => {

        if (weblinkIstUnvollstaendig(w)) {
            return `
                <div class="weblink-zeile">
                    <div class="weblink-eingabe">
                        <input type="text" value="${escapeHtml(w.label)}" placeholder="Beschriftung" oninput="window.weblinkGeaendert('${w._uid}', 'label', this.value)" onblur="window.weblinkFeldVerlassen()" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
                        <input type="url" value="${escapeHtml(w.url)}" placeholder="https://…" oninput="window.weblinkGeaendert('${w._uid}', 'url', this.value)" onblur="window.weblinkFeldVerlassen()" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
                    </div>
                    <button type="button" class="entfernen-button" onclick="window.weblinkEntfernen('${w._uid}')">✕</button>
                </div>
            `;
        }

        // Fertig ausgefüllt: ganz normaler Link-Button - Klick öffnet den
        // Link in einem neuen Tab, zum Entfernen gibt es den ✕-Button.
        return `
            <div class="weblink-zeile weblink-zeile-fertig">
                <a class="weblink-button" href="${escapeHtml(w.url)}" target="_blank" rel="noopener">🔗 ${escapeHtml(w.label)}</a>
                <button type="button" class="entfernen-button" onclick="window.weblinkEntfernen('${w._uid}')">✕</button>
            </div>
        `;

    }).join("");

}

function weblinkHinzufuegen() {

    const uid = neuerWeblinkUid();
    weblinksEntwurf.push({ _uid: uid, label: "", url: "" });

    renderWeblinksEditor();
    document.querySelector("#weblinksListe .weblink-eingabe input")?.focus();

}

function weblinkGeaendert(uid, feld, wert) {
    const w = weblinksEntwurf.find(w => w._uid === uid);
    if (w) {
        w[feld] = wert;
    }
}

// Verzögert, damit der Wechsel zwischen Beschriftung- und URL-Feld
// innerhalb derselben Zeile (per Tab/Klick/Enter) nicht durch ein
// Neu-Rendern mitten im Fokuswechsel unterbrochen wird.
let weblinkBlurTimeout = null;

function weblinkFeldVerlassen() {

    clearTimeout(weblinkBlurTimeout);

    weblinkBlurTimeout = setTimeout(() => {

        if (!document.activeElement?.closest(".weblink-eingabe")) {
            renderWeblinksEditor();
        }

    }, 150);

}

function weblinkEntfernen(uid) {
    weblinksEntwurf = weblinksEntwurf.filter(w => w._uid !== uid);
    renderWeblinksEditor();
}

function renderDateiAnzeige(projekt) {

    const box = document.getElementById("dateiAnzeige");
    const hatAnhang = projekt && (projekt.dateiPfad || projekt.dateiUrl);

    if (hatAnhang && !dateiEntfernen) {
        box.innerHTML = `
            ${anhangHtml(projekt, `${icon("link")} ${escapeHtml(projekt.dateiName || "Datei")}`)}
            <button type="button" class="entfernen-button" onclick="window.dateiEntfernenKlick()">✕</button>
        `;
    } else {
        box.innerHTML = "";
    }

}

function dateiEntfernenKlick() {
    dateiEntfernen = true;
    renderDateiAnzeige(null);
}

// --- PDF-Export ---
//
// Baut ein eigenständiges PDF (pdf-lib + fontkit, siehe projekte-pdf.js) statt
// sich auf den Druckdialog des Browsers zu verlassen - so sieht das Ergebnis
// auf jedem Gerät gleich aus statt vom Drucker-Setup abzuhängen.

async function projektDrucken(id) {

    const projekt = projekte.find(p => p.id === id);
    if (!projekt) {
        return;
    }

    try {
        await exportProjektPdf(projekt);
    } catch (fehler) {
        console.error("PDF-Export fehlgeschlagen:", fehler);
        alert("PDF konnte nicht erstellt werden: " + fehler.message);
    }

}

async function projektSpeichern() {

    const titel = document.getElementById("inputTitel").value.trim();

    if (!titel) {
        alert("Bitte einen Titel eingeben.");
        return;
    }

    const projektId = bearbeitetesProjektId || neueId();
    const bestehendesProjekt = projekte.find(p => p.id === bearbeitetesProjektId);

    ausgewaehlteDatei = document.getElementById("inputDatei").files[0] || null;

    if (ausgewaehlteDatei && ausgewaehlteDatei.size > MAX_DATEIGROESSE) {
        alert("Datei ist zu gross (max. 8 MB).");
        return;
    }

    const startDatum = document.getElementById("inputStartDatum").value;
    const endDatum = document.getElementById("inputEndDatum").value;

    let verschiebeStart = document.getElementById("inputVerschiebeStart").value;
    let verschiebeEnde = document.getElementById("inputVerschiebeEnde").value;

    if (verschiebeStart && (!verschiebeEnde || verschiebeEnde < verschiebeStart)) {
        verschiebeEnde = verschiebeStart;
    }

    const daten = {
        geloescht: false,
        titel,
        beschreibung: document.getElementById("inputBeschreibung").value.trim(),
        verantwortlich: document.getElementById("inputVerantwortlich").value.trim(),
        anzahlPersonen: Number(document.getElementById("inputAnzahlPersonen").value) || 0,
        dauerTage: Number(document.getElementById("inputDauerTage").value) || 0,
        kosten: kostenGesamtTotal(),
        kostenpositionen: kostenEntwurf
            .filter(p => p.position.trim() !== "")
            .map(({ _uid, ...rest }) => rest),
        status: document.getElementById("inputStatus").value,
        checkliste: checklisteEntwurf.filter(p => p.text.trim() !== ""),
        weblinks: weblinksEntwurf
            .filter(w => w.label.trim() !== "" && w.url.trim() !== "")
            .map(({ _uid, ...rest }) => rest),
        startDatum: startDatum || undefined,
        endDatum: endDatum || undefined,
        verschiebeStart: verschiebeStart || undefined,
        verschiebeEnde: verschiebeStart ? verschiebeEnde : undefined
    };

    if (!bearbeitetesProjektId) {
        daten.reihenfolge = projekte.length;
        daten.erstelltAm = jetzt();
    }

    if (ausgewaehlteDatei) {

        let ergebnis;

        try {
            ergebnis = await anhangHochladen(projektId, ausgewaehlteDatei);
        } catch (fehler) {

            alert(fehler.message === "ANMELDUNG"
                ? "Für Anhänge braucht es die Anmeldung an der Nextcloud (Zahnrad oben). Das Projekt wurde nicht gespeichert."
                : "Anhang konnte nicht hochgeladen werden: " + fehler.message +
                  "\nDas Projekt wurde nicht gespeichert.");

            return;

        }

        // Erst wenn die neue Datei oben liegt, die alte wegräumen.
        await alterAnhangWeg(bestehendesProjekt);

        daten.dateiPfad = ergebnis.pfad;
        daten.dateiName = ergebnis.name;
        daten.dateiUrl = undefined;
        daten.dateiId = undefined;

    } else if (dateiEntfernen && (bestehendesProjekt?.dateiPfad || bestehendesProjekt?.dateiId)) {

        await alterAnhangWeg(bestehendesProjekt);

        daten.dateiPfad = undefined;
        daten.dateiUrl = undefined;
        daten.dateiId = undefined;
        daten.dateiName = undefined;

    }

    projektSammlung.aendern(projektId, daten);
    ereignisFuerProjektSynchronisieren(projektId, titel, startDatum, endDatum, verschiebeStart, verschiebeEnde);

    schliesseEditor();

}

// Spiegelt die optionale Zeitspanne (und ein optionales Verschiebedatum)
// eines Projekts als Eintrag in ereignisse.json – mit einer aus der
// Projekt-ID abgeleiteten id, damit kein Nachschlagen nötig ist.
//
// Der Kalender zeigt diese Einträge seit dem Umbau nicht mehr an (sie
// tragen eine projektId); sie bleiben trotzdem erhalten, damit der
// Entscheid umkehrbar ist und die Zeitplanung im Projekte-Modul
// weiterhin an einem Ort steht.
function ereignisFuerProjektSynchronisieren(projektId, titel, startDatum, endDatum, verschiebeStart, verschiebeEnde) {

    const ereignisId = "projekt-" + projektId;

    if (startDatum && endDatum) {

        ereignisSammlung.aendern(ereignisId, {
            titel,
            vonDatum: startDatum,
            bisDatum: endDatum,
            ganztags: true,
            projektId,
            verschiebeVon: verschiebeStart && verschiebeEnde ? verschiebeStart : undefined,
            verschiebeBis: verschiebeStart && verschiebeEnde ? verschiebeEnde : undefined
        });

    } else {

        ereignisSammlung.loeschen(ereignisId);

    }

}

async function projektLoeschen(id) {

    const projekt = projekte.find(p => p.id === id);

    if (!confirm(`Projekt "${projekt?.titel || ""}" wirklich löschen?`)) {
        return;
    }

    // Soft delete: die Datei bleibt vorerst erhalten (erst bei endgültigem
    // Löschen aus dem Papierkorb entfernt), das Kalender-Ereignis
    // verschwindet aber sofort, damit ein "gelöschtes" Projekt nicht mehr
    // im Kalender auftaucht.
    projektSammlung.aendern(id, { geloescht: true });
    ereignisSammlung.loeschen("projekt-" + id);

}

async function projektWiederherstellen(id) {

    const projekt = projekte.find(p => p.id === id);
    if (!projekt) {
        return;
    }

    projektSammlung.aendern(id, { geloescht: false });

    if (projekt.startDatum && projekt.endDatum) {
        ereignisFuerProjektSynchronisieren(
            id, projekt.titel, projekt.startDatum, projekt.endDatum,
            projekt.verschiebeStart, projekt.verschiebeEnde
        );
    }

}

async function projektEndgueltigLoeschen(id) {

    const projekt = projekte.find(p => p.id === id);

    if (!confirm(`Projekt "${projekt?.titel || ""}" endgültig löschen? Das kann nicht rückgängig gemacht werden.`)) {
        return;
    }

    alterAnhangWeg(projekt);

    projektSammlung.loeschen(id);
    ereignisSammlung.loeschen("projekt-" + id);

}

// --- Status-Konfiguration ---

let statusUidZaehler = 0;

function neueStatusUid() {
    return "s" + (statusUidZaehler++);
}

function oeffneStatusConfig() {

    statusConfigEntwurf = statusOptionen.map(s => ({ ...s, _uid: neueStatusUid() }));
    renderStatusConfigListe();
    document.getElementById("statusConfigOverlay").classList.remove("hidden");

}

function schliesseStatusConfig() {
    document.getElementById("statusConfigOverlay").classList.add("hidden");
}

function renderStatusConfigListe() {

    document.getElementById("statusConfigListe").innerHTML = statusConfigEntwurf.map(eintrag => `
        <div class="status-config-zeile"
            draggable="true"
            data-uid="${eintrag._uid}"
            ondragstart="window.statusDragStart(event)"
            ondragover="window.statusDragOver(event)"
            ondrop="window.statusDragDrop(event)"
            ondragend="window.statusDragEnd(event)"
        >
            <div class="karte-griff" title="Zum Verschieben ziehen">${icon("griff")}</div>
            <input type="text" value="${escapeHtml(eintrag.name)}" oninput="window.statusOptionGeaendert('${eintrag._uid}', this.value)">
            <div class="farb-swatches">
                ${FARB_VORSCHLAEGE.map(token => `
                    <button
                        type="button"
                        class="farb-swatch ${TONSTUFEN[token]} ${eintrag.farbe === token ? "ausgewaehlt" : ""}"
                        title="Darstellung: ${TONSTUFEN[token]}"
                        onclick="window.statusFarbeSetzen('${eintrag._uid}', '${token}')"
                    ></button>
                `).join("")}
            </div>
            <button type="button" class="entfernen-button" onclick="window.statusOptionEntfernen('${eintrag._uid}')">✕</button>
        </div>
    `).join("");

}

function statusOptionHinzufuegen() {
    statusConfigEntwurf.push({ name: "", farbe: FARB_VORSCHLAEGE[statusConfigEntwurf.length % FARB_VORSCHLAEGE.length], _uid: neueStatusUid() });
    renderStatusConfigListe();
    const felder = document.querySelectorAll("#statusConfigListe input[type=text]");
    felder[felder.length - 1]?.focus();
}

function statusOptionGeaendert(uid, wert) {
    const eintrag = statusConfigEntwurf.find(e => e._uid === uid);
    if (eintrag) {
        eintrag.name = wert;
    }
}

function statusFarbeSetzen(uid, token) {
    const eintrag = statusConfigEntwurf.find(e => e._uid === uid);
    if (eintrag) {
        eintrag.farbe = token;
    }
    renderStatusConfigListe();
}

function statusOptionEntfernen(uid) {
    statusConfigEntwurf = statusConfigEntwurf.filter(e => e._uid !== uid);
    renderStatusConfigListe();
}

// Gleiche Live-Verschiebe-Technik wie bei den Projekte-Karten (siehe
// dragStart/dragOver dort) – Reihenfolge bleibt rein lokal in
// statusConfigEntwurf, bis "Speichern" geklickt wird.
function statusConfigZeilenElemente() {
    return [...document.querySelectorAll("#statusConfigListe .status-config-zeile")];
}

function statusDragStart(event) {
    statusZiehElement = event.currentTarget;
    statusDropErfolgreich = false;
    event.dataTransfer.effectAllowed = "move";
    event.currentTarget.classList.add("dragging");
}

function statusDragOver(event) {

    event.preventDefault();

    if (!statusZiehElement) {
        return;
    }

    const zielEl = event.currentTarget;
    if (zielEl === statusZiehElement) {
        return;
    }

    const rect = zielEl.getBoundingClientRect();
    const nachUnten = (event.clientY - rect.top) > rect.height / 2;

    if (nachUnten) {
        zielEl.after(statusZiehElement);
    } else {
        zielEl.before(statusZiehElement);
    }

}

function statusDragDrop(event) {

    event.preventDefault();
    event.stopPropagation();

    if (!statusZiehElement) {
        return;
    }

    statusDropErfolgreich = true;

    const neueReihenfolge = statusConfigZeilenElemente().map(el => el.dataset.uid);
    statusConfigEntwurf.sort((a, b) => neueReihenfolge.indexOf(a._uid) - neueReihenfolge.indexOf(b._uid));

}

function statusDragEnd(event) {

    event.currentTarget.classList.remove("dragging");

    if (!statusDropErfolgreich && statusZiehElement) {
        renderStatusConfigListe();
    }

    statusZiehElement = null;

}

async function statusConfigSpeichern() {

    const optionen = statusConfigEntwurf
        .map(s => ({ name: s.name.trim(), farbe: s.farbe }))
        .filter(s => s.name);

    if (optionen.length === 0) {
        alert("Bitte mindestens einen Status behalten.");
        return;
    }

    konfigSammlung.setzen({ id: "projektStatus", werte: optionen });

    schliesseStatusConfig();

}

// Von den inline onclick-Handlern im gerenderten HTML aus erreichbar
// (bei ES-Modulen sind Top-Level-Funktionen sonst nicht global sichtbar).
window.statusInZeileGeaendert = statusInZeileGeaendert;
window.neuesProjekt = neuesProjekt;
window.projektBearbeiten = projektBearbeiten;
window.schliesseEditor = schliesseEditor;
window.checklistePunktHinzufuegen = checklistePunktHinzufuegen;
window.checklistePunktGeaendert = checklistePunktGeaendert;
window.checklistePunktEntfernen = checklistePunktEntfernen;
window.kostenpositionHinzufuegen = kostenpositionHinzufuegen;
window.kostenpositionGeaendert = kostenpositionGeaendert;
window.kostenpositionEntfernen = kostenpositionEntfernen;
window.kostenDragStart = kostenDragStart;
window.kostenDragOver = kostenDragOver;
window.kostenDragDrop = kostenDragDrop;
window.kostenDragEnd = kostenDragEnd;
window.weblinkHinzufuegen = weblinkHinzufuegen;
window.weblinkGeaendert = weblinkGeaendert;
window.weblinkFeldVerlassen = weblinkFeldVerlassen;
window.weblinkEntfernen = weblinkEntfernen;
window.dateiEntfernenKlick = dateiEntfernenKlick;
window.anhangOeffnen = anhangOeffnen;
window.projektDrucken = projektDrucken;
window.projektSpeichern = projektSpeichern;
window.projektLoeschen = projektLoeschen;
window.projektWiederherstellen = projektWiederherstellen;
window.projektEndgueltigLoeschen = projektEndgueltigLoeschen;
function hilfeOeffnen() {
    document.getElementById("hilfeOverlay").classList.remove("hidden");
}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;
window.oeffneStatusConfig = oeffneStatusConfig;
window.schliesseStatusConfig = schliesseStatusConfig;
window.statusOptionHinzufuegen = statusOptionHinzufuegen;
window.statusOptionGeaendert = statusOptionGeaendert;
window.statusFarbeSetzen = statusFarbeSetzen;
window.statusOptionEntfernen = statusOptionEntfernen;
window.statusDragStart = statusDragStart;
window.statusDragOver = statusDragOver;
window.statusDragDrop = statusDragDrop;
window.statusDragEnd = statusDragEnd;
window.statusConfigSpeichern = statusConfigSpeichern;

init();
