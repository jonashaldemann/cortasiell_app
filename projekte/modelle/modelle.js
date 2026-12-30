// ============================================================
// 3D-Modelle - Unterbereich von Projekte.
//
// Eine Übersicht mit Kacheln, dahinter ein Betrachter, der
// Rhino-Dateien (.3dm) im Browser zeigt: Geometrie und Punktwolken,
// ohne dass jemand Rhino installieren muss.
//
// Ablage wie bei den Projekt-Anhängen: die Dateien liegen auf der
// Nextcloud im freigegebenen Ordner, hier unter
//
//     modelle/<modellId>/<dateiname>.3dm
//     modelle/<modellId>/vorschau.jpg
//
// Damit sind sie im TimeMachine-Backup und nur für Angemeldete
// lesbar - wer ein Modell anschauen soll, braucht denselben Zugang
// wie für den Rest der App. Die Beschreibungen selbst stehen in
// modelle.json, wie alle anderen Daten (siehe shared/speicher.js).
//
// Das Vorschaubild entsteht beim ersten Öffnen eines Modells: der
// Betrachter gibt sein Bild als JPEG ab, das wandert neben die Datei
// und erspart der Übersicht eine Wand aus gleichen Platzhaltern.
//
// three.js und rhino3dm (gut ein Megabyte) werden erst geladen, wenn
// wirklich ein Modell geöffnet wird - siehe betrachter.js.
// ============================================================

import {
    anhangHochladen,
    anhangHolen,
    anhangLoeschen,
    istDemo,
    liste,
    neueId,
    jetzt,
    zustandText
} from "../../shared/speicher.js";
import "../../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { verschiebbarMachen } from "../../shared/drag-reorder.js";

const MODELL_ORDNER = "modelle";
const VORSCHAU_NAME = "vorschau.jpg";

// Die Grenze setzt nicht Nextcloud, sondern der Weg dorthin: durch den
// Cloudflare-Worker darf eine Anfrage höchstens 100 MB gross sein.
// Herunterladen ist davon nicht betroffen (das läuft als Strom), nur
// das Hochladen. Deshalb etwas Luft lassen.
const MAX_DATEIGROESSE = 95 * 1024 * 1024;

const ICONS_URL = new URL("../../shared/icons.svg", import.meta.url).href;

function icon(name, klasse = "ic ic-klein") {
    return `<svg class="${klasse}"><use href="${ICONS_URL}#${name}"></use></svg>`;
}

let modelle = []; // [{ id, titel, beschreibung, dateiPfad, ... }], sortiert
let sammlung = null;
let modelleDrag;

// --- Editor ---
let bearbeitetesId = null; // null = neues Modell
let ausgewaehlteDatei = null;

// --- Betrachter ---
let betrachterModul = null; // nachgeladenes ./betrachter.js
let betrachter = null;      // dessen Steuerpult
let offenesModell = null;
let aktuelleEbenen = [];

// Jeder Ladevorgang bekommt eine Marke. Wer nach einem await merkt,
// dass inzwischen ein anderes Modell dran ist (oder der Betrachter zu),
// steigt aus - sonst landet ein spät eintreffendes Modell in einer
// Szene, die längst jemand anderem gehört.
let ladeMarke = 0;

// Vorschaubilder brauchen die Zugangsdaten, haben also keine direkte
// Adresse: einmal geholt, bleiben sie als blob: in dieser Tabelle.
const vorschauUrls = new Map(); // dateiPfad -> blob:-Adresse

function escapeHtml(text) {

    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

}

function formatGroesse(bytes) {

    const zahl = Number(bytes || 0);

    if (!zahl) {
        return "";
    }

    if (zahl < 1024 * 1024) {
        return Math.round(zahl / 1024) + " kB";
    }

    return (zahl / 1024 / 1024).toLocaleString("de-CH", { maximumFractionDigits: 1 }) + " MB";

}

function formatAnzahl(zahl) {
    return Number(zahl || 0).toLocaleString("de-CH");
}

function formatDatum(iso) {

    if (!iso) {
        return "";
    }

    const d = new Date(iso);

    return isNaN(d) ? "" : d.toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric" });

}

// ------------------------------------------------------------
// Übersicht
// ------------------------------------------------------------

function init() {

    document.getElementById("hilfeMaxGroesse").textContent = formatGroesse(MAX_DATEIGROESSE);
    document.getElementById("editorHinweis").textContent =
        `Rhino-Datei (.3dm), bis ${formatGroesse(MAX_DATEIGROESSE)}. Beim Speichern in Rhino nicht «Klein speichern» wählen, sonst fehlen die Netze.`;

    modelleDrag = verschiebbarMachen({
        container: document.getElementById("modelleRaster"),
        itemSelector: ".modell-karte",
        griffSelector: ".karte-griff",
        onDrop: reihenfolgeGespeichert
    });

    document.getElementById("inputDatei").addEventListener("change", event => {
        ausgewaehlteDatei = event.target.files[0] || null;
        renderDateiAnzeige();
    });

    document.getElementById("btPunkte").addEventListener("input", event => {
        betrachter?.punktgroesseSetzen(Number(event.target.value));
    });

    window.addEventListener("popstate", verlaufBeachten);

    sammlung = liste("modelle");

    sammlung.beiAenderung((eintraege, zustand) => {

        modelle = [...eintraege].sort((a, b) => (a.reihenfolge ?? 0) - (b.reihenfolge ?? 0));

        // Während einer Ziehgeste nicht neu zeichnen - das würde den
        // Knoten unter dem Finger per innerHTML zerstören.
        if (!modelleDrag.istAktiv()) {
            renderListe();
        }

        statusAnzeigen(zustand);
        verlaufBeachten();

    });

    sammlung.start();

}

function statusAnzeigen(zustand) {

    document.getElementById("modelleStatus").textContent = istDemo()
        ? zustandText(zustand)
        : `${zustandText(zustand)} · Nextcloud`;

}

function renderListe() {

    const raster = document.getElementById("modelleRaster");

    if (modelle.length === 0) {

        raster.innerHTML = `
            <p class="md-leer">
                ${istDemo()
                    ? "Noch nichts da – und im Demomodus lässt sich auch nichts laden. Für 3D-Modelle braucht es die Anmeldung an der Nextcloud (Zahnrad oben)."
                    : "Noch keine Modelle. Oben rechts eine Rhino-Datei hinzufügen."}
            </p>
        `;

        return;

    }

    raster.innerHTML = modelle.map(renderKarte).join("");

    vorschauenNachladen();

}

function renderKarte(m) {

    const vorhandene = m.vorschauPfad ? vorschauUrls.get(m.vorschauPfad) : null;

    const bild = vorhandene
        ? `<img src="${vorhandene}" alt="">`
        : `<span class="modell-platzhalter">${icon("modell", "ic ic-gross")}</span>`;

    const zeile = [m.dateiName, formatGroesse(m.groesse), formatDatum(m.hochgeladenAm)]
        .filter(Boolean)
        .join(" · ");

    return `
        <article class="modell-karte" data-id="${m.id}" onclick="window.modellOeffnen('${m.id}')">

            <div class="modell-bild" ${m.vorschauPfad ? `data-vorschau="${escapeHtml(m.vorschauPfad)}"` : ""}>
                ${bild}
            </div>

            <div class="modell-text">
                <h3 class="modell-titel">${escapeHtml(m.titel)}</h3>
                ${m.beschreibung ? `<p class="modell-beschreibung">${escapeHtml(m.beschreibung)}</p>` : ""}
                <p class="modell-meta">${escapeHtml(zeile)}</p>
            </div>

            <div class="modell-aktionen">
                <span class="karte-griff" title="Zum Verschieben ziehen">${icon("griff")}</span>
                <button type="button" class="row-action" title="Angaben bearbeiten"
                        onclick="event.stopPropagation(); window.modellBearbeiten('${m.id}')">${icon("einstellungen")}</button>
                <button type="button" class="row-action" title="Löschen"
                        onclick="event.stopPropagation(); window.modellLoeschen('${m.id}')">${icon("papierkorb")}</button>
            </div>

        </article>
    `;

}

// Vorschaubilder nachreichen. Sie liegen hinter den Zugangsdaten, also
// holt sie der Browser nicht von allein - jedes wird einmal geholt und
// bleibt danach als blob: in vorschauUrls.
async function vorschauenNachladen() {

    const offene = modelle.filter(m => m.vorschauPfad && !vorschauUrls.has(m.vorschauPfad));

    for (const m of offene) {

        // Sofort vormerken: zeichnet die Liste gleich noch einmal neu
        // (ein Abgleich kann jederzeit eintreffen), soll dasselbe Bild
        // nicht ein zweites Mal geholt werden.
        vorschauUrls.set(m.vorschauPfad, "");

        try {

            const blob = await anhangHolen(m.vorschauPfad);
            const adresse = URL.createObjectURL(blob);

            vorschauUrls.set(m.vorschauPfad, adresse);

            const kasten = document.querySelector(`[data-vorschau="${CSS.escape(m.vorschauPfad)}"]`);

            if (kasten) {
                kasten.innerHTML = `<img src="${adresse}" alt="">`;
            }

        } catch (fehler) {

            // Fehlt die Vorschau, bleibt der Platzhalter stehen - das
            // ist kein Grund, die Übersicht mit Meldungen zu fluten.
            // Der leere Eintrag von oben bleibt stehen - der
            // Platzhalter tut es auch, und es wird nicht in jeder
            // Runde neu versucht.
            console.warn("Vorschau nicht ladbar:", m.vorschauPfad, fehler);

        }

    }

}

function reihenfolgeGespeichert(neueReihenfolge) {

    sammlung.setzenMehrere(
        neueReihenfolge
            .map((id, i) => {
                const vorhanden = modelle.find(m => m.id === id);
                return vorhanden ? { ...vorhanden, reihenfolge: i } : null;
            })
            .filter(Boolean)
    );

    modelle.sort((a, b) => neueReihenfolge.indexOf(a.id) - neueReihenfolge.indexOf(b.id));

}

// ------------------------------------------------------------
// Editor
// ------------------------------------------------------------

function neuesModell() {

    bearbeitetesId = null;
    ausgewaehlteDatei = null;

    document.getElementById("editorTitel").textContent = "Modell hinzufügen";
    document.getElementById("inputTitel").value = "";
    document.getElementById("inputBeschreibung").value = "";
    document.getElementById("inputDatei").value = "";

    renderDateiAnzeige();

    document.getElementById("editorOverlay").classList.remove("hidden");

}

function modellBearbeiten(id) {

    const m = modelle.find(e => e.id === id);

    if (!m) {
        return;
    }

    bearbeitetesId = id;
    ausgewaehlteDatei = null;

    document.getElementById("editorTitel").textContent = "Modell bearbeiten";
    document.getElementById("inputTitel").value = m.titel || "";
    document.getElementById("inputBeschreibung").value = m.beschreibung || "";
    document.getElementById("inputDatei").value = "";

    renderDateiAnzeige();

    document.getElementById("editorOverlay").classList.remove("hidden");

}

function renderDateiAnzeige() {

    const anzeige = document.getElementById("dateiAnzeige");
    const bestehend = modelle.find(m => m.id === bearbeitetesId);

    if (ausgewaehlteDatei) {
        anzeige.textContent = `Neu: ${ausgewaehlteDatei.name} (${formatGroesse(ausgewaehlteDatei.size)})`;
        return;
    }

    anzeige.textContent = bestehend?.dateiName
        ? `Zurzeit: ${bestehend.dateiName} (${formatGroesse(bestehend.groesse)}) – eine neue Datei ersetzt sie.`
        : "Noch keine Datei gewählt.";

}

function schliesseEditor() {
    document.getElementById("editorOverlay").classList.add("hidden");
}

async function modellSpeichern() {

    const titel = document.getElementById("inputTitel").value.trim();
    const beschreibung = document.getElementById("inputBeschreibung").value.trim();

    if (!titel) {
        alert("Bitte einen Titel eingeben.");
        return;
    }

    const bestehend = modelle.find(m => m.id === bearbeitetesId);

    if (!bestehend && !ausgewaehlteDatei) {
        alert("Bitte eine Rhino-Datei (.3dm) wählen.");
        return;
    }

    if (ausgewaehlteDatei && !/\.3dm$/i.test(ausgewaehlteDatei.name)) {
        alert("Es lassen sich nur Rhino-Dateien (.3dm) hochladen.");
        return;
    }

    if (ausgewaehlteDatei && ausgewaehlteDatei.size > MAX_DATEIGROESSE) {
        alert(`Die Datei ist ${formatGroesse(ausgewaehlteDatei.size)} gross – mehr als ${formatGroesse(MAX_DATEIGROESSE)} lässt der Proxy nicht durch.\n\nBei einer Punktwolke hilft es, sie in Rhino auszudünnen.`);
        return;
    }

    const id = bearbeitetesId || neueId();
    const knopf = document.getElementById("speichernKnopf");

    const daten = { titel, beschreibung };

    if (!bearbeitetesId) {
        daten.reihenfolge = modelle.length;
        daten.erstelltAm = jetzt();
    }

    if (ausgewaehlteDatei) {

        knopf.disabled = true;
        knopf.textContent = `Wird hochgeladen (${formatGroesse(ausgewaehlteDatei.size)})…`;

        let ergebnis;

        try {
            ergebnis = await anhangHochladen(id, ausgewaehlteDatei, MODELL_ORDNER);
        } catch (fehler) {

            knopf.disabled = false;
            knopf.textContent = "Speichern";

            alert(fehler.message === "ANMELDUNG"
                ? "Für 3D-Modelle braucht es die Anmeldung an der Nextcloud (Zahnrad oben). Es wurde nichts gespeichert."
                : "Die Datei konnte nicht hochgeladen werden: " + fehler.message + "\nEs wurde nichts gespeichert.");

            return;

        }

        knopf.disabled = false;
        knopf.textContent = "Speichern";

        // Erst wenn die neue Datei oben liegt, die alte wegräumen - und
        // nur, wenn sie wirklich eine andere ist (gleicher Dateiname =
        // gleicher Pfad, die wurde gerade überschrieben).
        if (bestehend?.dateiPfad && bestehend.dateiPfad !== ergebnis.pfad) {

            try {
                await anhangLoeschen(bestehend.dateiPfad);
            } catch (fehler) {
                console.warn("Alte Modelldatei blieb liegen:", fehler);
            }

        }

        // Die Vorschau zeigt das alte Modell - weg damit, beim nächsten
        // Öffnen entsteht eine neue.
        if (bestehend?.vorschauPfad) {

            try {
                await anhangLoeschen(bestehend.vorschauPfad);
            } catch (fehler) {
                console.warn("Alte Vorschau blieb liegen:", fehler);
            }

            vorschauUrls.delete(bestehend.vorschauPfad);
            daten.vorschauPfad = undefined;

        }

        daten.dateiPfad = ergebnis.pfad;
        daten.dateiName = ergebnis.name;
        daten.groesse = ausgewaehlteDatei.size;
        daten.hochgeladenAm = jetzt();

    }

    sammlung.aendern(id, daten);

    schliesseEditor();

}

async function modellLoeschen(id) {

    const m = modelle.find(e => e.id === id);

    if (!m) {
        return;
    }

    if (!confirm(`"${m.titel}" löschen? Die Datei auf der Nextcloud wird mitgelöscht – das lässt sich hier nicht rückgängig machen.`)) {
        return;
    }

    // Den ganzen Ordner des Modells entfernen, damit weder Datei noch
    // Vorschau zurückbleiben.
    try {
        await anhangLoeschen(`${MODELL_ORDNER}/${id}`);
    } catch (fehler) {

        if (fehler.message === "ANMELDUNG") {
            alert("Zum Löschen braucht es die Anmeldung an der Nextcloud (Zahnrad oben).");
            return;
        }

        console.warn("Modellordner blieb liegen:", fehler);

    }

    if (m.vorschauPfad) {
        vorschauUrls.delete(m.vorschauPfad);
    }

    sammlung.loeschen(id);

}

// ------------------------------------------------------------
// Betrachter
// ------------------------------------------------------------

// Ein geöffnetes Modell steht in der Adresse (#<id>). Damit lässt sich
// ein einzelnes Modell verschicken, und der Zurück-Knopf des Browsers
// schliesst den Betrachter, statt die Seite zu verlassen.
function modellOeffnen(id) {

    if (location.hash.slice(1) === id) {
        verlaufBeachten();
        return;
    }

    history.pushState({ modell: id }, "", "#" + id);
    verlaufBeachten();

}

function verlaufBeachten() {

    const id = decodeURIComponent(location.hash.slice(1));

    if (!id) {

        if (offenesModell) {
            betrachterVerbergen();
        }

        return;

    }

    if (offenesModell?.id === id) {
        return;
    }

    const m = modelle.find(e => e.id === id);

    // Beim Direktaufruf einer Adresse mit #id sind die Daten oft noch
    // nicht da - dann passiert hier nichts, und der nächste Abgleich
    // ruft uns erneut auf.
    // Ein Eintrag ohne Datei (etwa, weil das Hochladen abgebrochen
    // wurde) hat nichts zu zeigen.
    if (m?.dateiPfad) {
        betrachterZeigen(m);
    }

}

function betrachterSchliessen() {

    if (location.hash) {
        history.pushState({}, "", location.pathname + location.search);
    }

    betrachterVerbergen();

}

function betrachterVerbergen() {

    ladeMarke += 1; // laufendes Laden verfällt
    offenesModell = null;
    aktuelleEbenen = [];

    betrachter?.leeren();

    document.getElementById("betrachter").classList.add("hidden");
    document.getElementById("btEbenen").classList.add("hidden");
    document.body.classList.remove("betrachter-offen");

    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
    }

}

async function betrachterZeigen(m) {

    const meine = ++ladeMarke;

    offenesModell = m;

    document.getElementById("betrachter").classList.remove("hidden");
    document.body.classList.add("betrachter-offen");
    document.getElementById("btName").textContent = m.titel;
    document.getElementById("btMeta").textContent =
        [m.dateiName, formatGroesse(m.groesse)].filter(Boolean).join(" · ");
    document.getElementById("btHinweis").textContent = "";
    document.getElementById("btEbenen").classList.add("hidden");
    document.getElementById("btPunkteFeld").classList.add("hidden");

    ladenZeigen("Betrachter wird vorbereitet…");

    try {

        if (!betrachterModul) {
            betrachterModul = await import("./betrachter.js");
        }

    } catch (fehler) {

        console.warn("three.js nicht ladbar:", fehler);
        ladenMelden("Der 3D-Betrachter liess sich nicht laden. Er kommt aus dem Netz (cdn.jsdelivr.net) und braucht beim ersten Mal eine Internetverbindung.");
        return;

    }

    if (meine !== ladeMarke) {
        return;
    }

    try {

        if (!betrachter) {
            betrachter = betrachterModul.betrachterErzeugen(document.getElementById("btBuehne"));
        } else {
            betrachter.leeren();
            betrachter.groesseAngepasst();
        }

    } catch (fehler) {

        // Praktisch immer: der Browser gibt kein WebGL her (alte
        // Version, abgeschaltet, Grafiktreiber auf der schwarzen Liste).
        console.warn("Szene nicht aufbaubar:", fehler);
        ladenMelden("Dieser Browser kann kein 3D darstellen (WebGL fehlt). Mit einem aktuellen Safari, Chrome oder Firefox klappt es.");

        return;

    }

    let blob;

    try {

        ladenZeigen("Datei wird geladen…");

        blob = await anhangHolen(m.dateiPfad, (geladen, gesamt) => {

            if (meine === ladeMarke) {
                ladenFortschritt(geladen, gesamt);
            }

        });

    } catch (fehler) {

        if (meine !== ladeMarke) {
            return;
        }

        ladenMelden(fehler.message === "ANMELDUNG"
            ? "Zum Anschauen braucht es die Anmeldung an der Nextcloud (Zahnrad oben)."
            : fehler.message === "NICHT_GEFUNDEN"
                ? "Die Datei liegt nicht mehr auf der Nextcloud."
                : "Die Datei konnte nicht geladen werden: " + fehler.message);

        return;

    }

    if (meine !== ladeMarke) {
        return;
    }

    let objekt;

    try {

        ladenZeigen("Rhino-Datei wird ausgepackt…");

        objekt = await betrachterModul.rhinoDateiLesen(await blob.arrayBuffer());

    } catch (fehler) {

        if (meine !== ladeMarke) {
            return;
        }

        console.warn("3dm nicht lesbar:", fehler);
        ladenMelden("Die Datei liess sich nicht lesen. Ist es wirklich eine Rhino-Datei (.3dm)?");

        return;

    }

    if (meine !== ladeMarke) {
        return;
    }

    const info = betrachter.modellSetzen(objekt);

    ladenVerbergen();
    infoAnzeigen(info, objekt.userData?.warnings || []);
    ebenenlisteBauen(info.ebenen);

    if (info.punkte > 0) {

        const feld = document.getElementById("btPunkteFeld");
        feld.classList.remove("hidden");
        betrachter.punktgroesseSetzen(Number(document.getElementById("btPunkte").value));

    }

    vorschauSichern(m, meine);

}

// Was in der Datei steckt - und, wichtiger, was nicht: Flächen und
// Volumenkörper ohne Netz bleiben unsichtbar. Das ist der häufigste
// Grund für ein scheinbar leeres Modell, deshalb steht es hier und
// nicht nur in der Konsole.
function infoAnzeigen(info, warnungen) {

    const teile = [];

    if (info.objekte) {
        teile.push(`${formatAnzahl(info.objekte)} Objekte`);
    }

    if (info.dreiecke) {
        teile.push(`${formatAnzahl(info.dreiecke)} Dreiecke`);
    }

    if (info.punkte) {
        teile.push(`${formatAnzahl(info.punkte)} Punkte`);
    }

    if (info.groesse) {
        const masse = [info.groesse.x, info.groesse.y, info.groesse.z]
            .map(w => w.toLocaleString("de-CH", { maximumFractionDigits: 1 }))
            .join(" × ");
        teile.push(`${masse} (Modelleinheiten)`);
    }

    const ohneNetz = warnungen.filter(w => w.type === "missing mesh").length;

    if (ohneNetz > 0) {
        teile.push(`${formatAnzahl(ohneNetz)} Objekte ohne Netz – in Rhino ohne «Klein speichern» sichern`);
    }

    if (info.leer) {
        teile.push("Nichts Sichtbares in der Datei gefunden");
    }

    document.getElementById("btHinweis").textContent = teile.join(" · ");

}

function ebenenlisteBauen(ebenen) {

    aktuelleEbenen = ebenen || [];

    const kasten = document.getElementById("btEbenen");
    const knopf = document.getElementById("btEbenenKnopf");

    knopf.classList.toggle("hidden", aktuelleEbenen.length < 2);

    if (aktuelleEbenen.length < 2) {
        kasten.classList.add("hidden");
        return;
    }

    kasten.innerHTML = `
        <h3 class="bt-ebenen-titel">Ebenen</h3>
        ${aktuelleEbenen.map((e, i) => `
            <label class="bt-ebene">
                <input type="checkbox" data-ebene="${i}" ${e.sichtbar ? "checked" : ""}>
                <span class="bt-ebene-name" title="${escapeHtml(e.name)}">${escapeHtml(e.name)}</span>
                <span class="bt-ebene-zahl">${formatAnzahl(e.anzahl)}</span>
            </label>
        `).join("")}
    `;

    kasten.querySelectorAll("input[data-ebene]").forEach(feld => {

        feld.addEventListener("change", () => {
            betrachter?.ebeneSetzen(aktuelleEbenen[Number(feld.dataset.ebene)], feld.checked);
        });

    });

}

// Vorschaubild für die Übersicht - nur einmal pro Modell und nur im
// angemeldeten Betrieb (im Demomodus liesse sich ohnehin nichts
// hochladen).
async function vorschauSichern(m, meine) {

    if (m.vorschauPfad || istDemo()) {
        return;
    }

    // Kurz warten, damit die Kamerabewegung ausgelaufen ist und das
    // Bild nicht halb verwischt gespeichert wird.
    await new Promise(fertig => setTimeout(fertig, 500));

    if (meine !== ladeMarke) {
        return;
    }

    try {

        const blob = await betrachter.vorschauBild();

        if (!blob || meine !== ladeMarke) {
            return;
        }

        const ergebnis = await anhangHochladen(
            m.id,
            new File([blob], VORSCHAU_NAME, { type: "image/jpeg" }),
            MODELL_ORDNER
        );

        vorschauUrls.set(ergebnis.pfad, URL.createObjectURL(blob));
        sammlung.aendern(m.id, { vorschauPfad: ergebnis.pfad });

    } catch (fehler) {

        // Eine fehlende Vorschau ist ein Schönheitsfehler, kein Grund
        // für eine Meldung mitten im Anschauen.
        console.warn("Vorschau konnte nicht gespeichert werden:", fehler);

    }

}

// --- Ladeanzeige ---

function ladenZeigen(text) {

    letzteFortschrittszeit = 0;
    document.getElementById("btLaden").classList.remove("hidden");
    document.getElementById("btLadenText").textContent = text;
    document.getElementById("btBalken").style.width = "0%";

}

// Die Rückmeldung kommt pro Netzpaket - bei einer 90-MB-Datei sind
// das einige tausend Aufrufe. Höchstens zehnmal je Sekunde anfassen;
// schneller sieht es ohnehin niemand.
let letzteFortschrittszeit = 0;

function ladenFortschritt(geladen, gesamt) {

    const jetztMs = performance.now();
    const fertig = gesamt && geladen >= gesamt;

    if (!fertig && jetztMs - letzteFortschrittszeit < 100) {
        return;
    }

    letzteFortschrittszeit = jetztMs;

    document.getElementById("btLadenText").textContent = gesamt
        ? `Datei wird geladen… ${formatGroesse(geladen)} von ${formatGroesse(gesamt)}`
        : `Datei wird geladen… ${formatGroesse(geladen)}`;

    document.getElementById("btBalken").style.width = gesamt
        ? Math.round((geladen / gesamt) * 100) + "%"
        : "0%";

}

function ladenMelden(text) {

    document.getElementById("btLaden").classList.remove("hidden");
    document.getElementById("btLadenText").textContent = text;
    document.getElementById("btBalken").style.width = "0%";

}

function ladenVerbergen() {
    document.getElementById("btLaden").classList.add("hidden");
}

// --- Knöpfe im Betrachter ---

function ebenenUmschalten() {
    document.getElementById("btEbenen").classList.toggle("hidden");
}

function ansichtZuruecksetzen() {
    betrachter?.ansichtZuruecksetzen();
}

function vollbildUmschalten() {

    const el = document.getElementById("betrachter");

    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
        return;
    }

    // iOS auf dem iPhone kennt requestFullscreen nicht - dort bleibt es
    // bei der normalen Ansicht, die ohnehin den ganzen Schirm füllt.
    el.requestFullscreen?.().catch(fehler => console.warn("Vollbild nicht möglich:", fehler));

}

// Die Originaldatei herausgeben - wer Rhino hat, soll sie weiter-
// verwenden können.
async function modellHerunterladen() {

    const m = offenesModell;

    if (!m?.dateiPfad) {
        return;
    }

    try {

        const blob = await anhangHolen(m.dateiPfad);
        const adresse = URL.createObjectURL(blob);
        const link = document.createElement("a");

        link.href = adresse;
        link.download = m.dateiName || "modell.3dm";
        link.click();

        setTimeout(() => URL.revokeObjectURL(adresse), 60000);

    } catch (fehler) {

        alert("Die Datei konnte nicht geladen werden: " + fehler.message);

    }

}

// --- Hilfe ---

function hilfeOeffnen() {
    document.getElementById("hilfeOverlay").classList.remove("hidden");
}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

// Von den inline onclick-Handlern im gerenderten HTML aus erreichbar
// (bei ES-Modulen sind Top-Level-Funktionen sonst nicht global sichtbar).
window.neuesModell = neuesModell;
window.modellBearbeiten = modellBearbeiten;
window.modellLoeschen = modellLoeschen;
window.modellOeffnen = modellOeffnen;
window.modellSpeichern = modellSpeichern;
window.schliesseEditor = schliesseEditor;
window.betrachterSchliessen = betrachterSchliessen;
window.ebenenUmschalten = ebenenUmschalten;
window.ansichtZuruecksetzen = ansichtZuruecksetzen;
window.vollbildUmschalten = vollbildUmschalten;
window.modellHerunterladen = modellHerunterladen;
window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;

init();
