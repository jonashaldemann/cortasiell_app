// ============================================================
// 3D-Modelle - die Kachelreihe über der Projektliste und der
// Betrachter dahinter. Eingebunden von projekte/index.html.
//
// Reines Front-End: die App legt keine Modelle an und verwaltet keine
// Liste, sondern schaut nach, was im Nextcloud-Ordner liegt.
//
//     modelle/rustico-bestand.3dm      <- von Hand hineingelegt
//     modelle/vorschau/rustico-bestand.jpg
//
// Jonas legt die Dateien im Finder ab (der Nextcloud-Client schiebt
// sie hoch), alle anderen schauen sie an. Damit gibt es keinen Weg
// mehr durch den Proxy nach oben - und also auch keine Obergrenze von
// 95 MB mehr, die das Hochladen gesetzt hatte.
//
// Der Titel kommt aus dem Dateinamen: "rustico-bestand.3dm" wird zu
// "Rustico Bestand". Eine Zahl am Anfang ("01_...") bestimmt die
// Reihenfolge und erscheint nicht im Titel. Umbenennen im Finder
// genügt also, um Beschriftung oder Reihenfolge zu ändern.
//
// Das Einzige, was die App noch schreibt, ist das Vorschaubild: es
// entsteht beim ersten Öffnen eines Modells aus dem Bild des
// Betrachters und landet in modelle/vorschau/.
//
// three.js und rhino3dm (gut ein Megabyte) werden erst geladen, wenn
// wirklich ein Modell geöffnet wird - siehe betrachter.js. Die
// Projektseite wird davon also nicht schwerer.
//
// Liegt nichts im Ordner, bleibt der ganze Abschnitt ausgeblendet -
// wer keine Modelle hat, sieht die Projektseite wie zuvor.
// ============================================================

import {
    anhangHolen,
    dateiAblegen,
    dateiAlsPuffer,
    dateinameBereinigen,
    istDemo,
    ordnerListe
} from "../../shared/speicher.js";
import "../../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import { zusatzLesen } from "./rhino-zusatz.js";

const MODELL_ORDNER = "modelle";
const VORSCHAU_ORDNER = `${MODELL_ORDNER}/vorschau`;

// Der zuletzt gesehene Stand des Ordners, damit die Übersicht sofort
// etwas zeigt und auch ohne Netz nicht leer dasteht (die Modelle
// selbst lassen sich dann natürlich nicht öffnen).
const CACHE_SCHLUESSEL = "cortasiell_modelle_ordner";

const ICONS_URL = new URL("../../shared/icons.svg", import.meta.url).href;

function icon(name, klasse = "ic ic-klein") {
    return `<svg class="${klasse}"><use href="${ICONS_URL}#${name}"></use></svg>`;
}

let modelle = []; // [{ id, titel, pfad, dateiName, groesse, geaendertAm, vorschauPfad }]

// --- Betrachter ---
let betrachterModul = null; // nachgeladenes ./betrachter.js
let betrachter = null;      // dessen Steuerpult
let offenesModell = null;
let aktuelleEbenen = [];
let aktuelleAnsichten = [];  // gespeicherte Ansichten aus der Datei
let aktuelleSchnitte = [];   // drei eigene + die aus der Datei

// Jeder Ladevorgang bekommt eine Marke. Wer nach einem await merkt,
// dass inzwischen ein anderes Modell dran ist (oder der Betrachter zu),
// steigt aus - sonst landet ein spät eintreffendes Modell in einer
// Szene, die längst jemand anderem gehört.
let ladeMarke = 0;

// Vorschaubilder brauchen die Zugangsdaten, haben also keine direkte
// Adresse: einmal geholt, bleiben sie als blob: in dieser Tabelle.
const vorschauUrls = new Map(); // vorschauPfad -> blob:-Adresse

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
// Aus Dateinamen werden Titel
// ------------------------------------------------------------

// "01_rustico-bestand.3dm" -> "Rustico Bestand"
//
// Grossgeschrieben wird nur, was durchgehend klein ist: so bleiben
// "EG", "3D" oder "Nordfassade" so stehen, wie sie gemeint waren.
function titelAusDateiname(name) {

    const ohneEndung = name.replace(/\.3dm$/i, "");
    const ohneNummer = ohneEndung.replace(/^\d+[\s._-]+/, "");

    const woerter = ohneNummer
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .map(wort => (wort === wort.toLowerCase() ? wort.charAt(0).toUpperCase() + wort.slice(1) : wort));

    return woerter.join(" ") || ohneEndung;

}

// Kennung eines Modells - steckt in der Adresse (#...) und benennt das
// Vorschaubild. Aus dem Pfad abgeleitet, damit sie stabil bleibt und
// ein verschickter Link morgen noch dasselbe Modell zeigt.
function idAusPfad(pfad) {

    const ohne = pfad
        .replace(new RegExp(`^${MODELL_ORDNER}/`), "")
        .replace(/\.3dm$/i, "")
        .replace(/\//g, "__"); // aus einem Unterordner wird ein Teil des Namens

    // dateinameBereinigen macht daraus etwas, das als Dateiname und in
    // einer Adresse gleichermassen unverfänglich ist (Umlaute
    // übersetzt, alles Übrige ausser A-Z a-z 0-9 . _ - zu "_").
    return dateinameBereinigen(ohne) || "modell";

}
// ------------------------------------------------------------
// Den Ordner ansehen
// ------------------------------------------------------------

// Alles, was nach einem Modell aussieht. Flach ist der Normalfall;
// zusätzlich wird eine Ebene tiefer nachgesehen, damit Modelle aus der
// Zeit, als die App noch selbst hochlud (modelle/<id>/datei.3dm), nicht
// unsichtbar werden. Solange der Ordner flach bleibt, kostet das
// nichts - dann gibt es keine Unterordner zu durchsuchen.
async function modelleAusOrdner() {

    const oben = await ordnerListe(MODELL_ORDNER);
    const dateien = oben.filter(e => !e.istOrdner);

    const unterordner = oben.filter(e => e.istOrdner && e.name !== "vorschau");

    for (const ordner of unterordner) {
        const drin = await ordnerListe(ordner.pfad);
        dateien.push(...drin.filter(e => !e.istOrdner));
    }

    return dateien
        .filter(e => /\.3dm$/i.test(e.name))
        .map(e => {

            const id = idAusPfad(e.pfad);

            return {
                id,
                titel: titelAusDateiname(e.name),
                pfad: e.pfad,
                dateiName: e.name,
                groesse: e.groesse,
                geaendertAm: e.geaendertAm,
                vorschauPfad: `${VORSCHAU_ORDNER}/${id}.jpg`
            };

        })
        .sort((a, b) => a.pfad.localeCompare(b.pfad, "de", { numeric: true }));

}

function cacheLesen() {

    try {
        return JSON.parse(localStorage.getItem(CACHE_SCHLUESSEL) || "[]");
    } catch (fehler) {
        return [];
    }

}

function cacheSchreiben(liste) {

    try {
        localStorage.setItem(CACHE_SCHLUESSEL, JSON.stringify(liste));
    } catch (fehler) {
        console.warn("Zwischenspeicher voll:", fehler);
    }

}

let laeuftGerade = false;

async function aktualisieren() {

    if (laeuftGerade) {
        return;
    }

    laeuftGerade = true;

    try {

        modelle = await modelleAusOrdner();
        cacheSchreiben(modelle);

        renderListe();
        verlaufBeachten();

    } catch (fehler) {

        // Still bleiben: die Projektseite soll wegen der Modelle keine
        // Fehlermeldung tragen. Was nicht geladen werden konnte, zeigt
        // sich beim Öffnen eines Modells deutlich genug.
        console.warn("Modell-Ordner nicht lesbar:", fehler);

    } finally {

        laeuftGerade = false;

    }

}

// ------------------------------------------------------------
// Übersicht
// ------------------------------------------------------------

function init() {

    document.getElementById("btPunkte").addEventListener("input", event => {
        betrachter?.punktgroesseSetzen(Number(event.target.value));
    });

    auswahlAnmelden();
    schnittReglerAnmelden();

    window.addEventListener("popstate", verlaufBeachten);

    // Modelle ändern sich selten - statt im Takt zu fragen, wird beim
    // Zurückkommen auf den Tab und von Hand nachgesehen.
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            aktualisieren();
        }
    });

    window.addEventListener("online", () => aktualisieren());

    // Erst der zuletzt bekannte Stand, damit die Kacheln sofort
    // dastehen - dann nachsehen, was wirklich im Ordner liegt.
    modelle = cacheLesen();
    renderListe();

    aktualisieren();

}

function renderListe() {

    const bereich = document.getElementById("modelleBereich");
    const raster = document.getElementById("modelleRaster");

    // Ohne Modelle gar kein Abschnitt - keine leere Überschrift und
    // keine Erklärung, wo die Dateien hingehören. Das steht in der
    // Hilfe, nicht auf der Seite.
    bereich.classList.toggle("hidden", modelle.length === 0);

    if (modelle.length === 0) {
        raster.innerHTML = "";
        return;
    }

    raster.innerHTML = modelle.map(renderKarte).join("");

    vorschauenNachladen();

}

function renderKarte(m) {

    const vorhandene = vorschauUrls.get(m.vorschauPfad);

    const bild = vorhandene
        ? `<img src="${vorhandene}" alt="">`
        : `<span class="modell-platzhalter">${icon("modell", "ic ic-gross")}</span>`;

    const zeile = [m.dateiName, formatGroesse(m.groesse), formatDatum(m.geaendertAm)]
        .filter(Boolean)
        .join(" · ");

    return `
        <article class="modell-karte" data-id="${escapeHtml(m.id)}"
                 onclick="window.modellOeffnen('${escapeHtml(m.id)}')">

            <div class="modell-bild" data-vorschau="${escapeHtml(m.vorschauPfad)}">
                ${bild}
            </div>

            <div class="modell-text">
                <h3 class="modell-titel">${escapeHtml(m.titel)}</h3>
                <p class="modell-meta">${escapeHtml(zeile)}</p>
            </div>

        </article>
    `;

}

// Vorschaubilder nachreichen. Sie liegen hinter den Zugangsdaten, also
// holt sie der Browser nicht von allein - jedes wird einmal geholt und
// bleibt danach als blob: in vorschauUrls. Fehlt eines, bleibt der
// Platzhalter stehen; es entsteht beim ersten Öffnen des Modells.
async function vorschauenNachladen() {

    const offene = modelle.filter(m => !vorschauUrls.has(m.vorschauPfad));

    for (const m of offene) {

        // Sofort vormerken, damit dasselbe Bild nicht ein zweites Mal
        // geholt wird, wenn gleich neu gezeichnet wird.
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

            // Eine fehlende Vorschau ist der Normalfall bei einem neu
            // abgelegten Modell - kein Grund für eine Meldung.
            if (fehler.message !== "NICHT_GEFUNDEN") {
                console.warn("Vorschau nicht ladbar:", m.vorschauPfad, fehler);
            }

        }

    }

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

    // Beim Direktaufruf einer Adresse mit #id ist der Ordner oft noch
    // nicht gelesen - dann passiert hier nichts, und der Abgleich ruft
    // uns gleich nochmals auf.
    if (m) {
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
    document.getElementById("btAnsichten").classList.add("hidden");
    document.getElementById("btSchnitte").classList.add("hidden");
    document.getElementById("btWiederZeigen").classList.add("hidden");
    document.getElementById("btSchnittRegler").classList.add("hidden");
    auswahlAufheben();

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

    let puffer;

    try {

        ladenZeigen("Modell wird geladen…");

        // Direkt in einen Puffer, nicht über Blob und arrayBuffer -
        // das spart zwei vollständige Kopien der Datei (siehe
        // dateiAlsPuffer in shared/speicher.js).
        puffer = await dateiAlsPuffer(m.pfad, (geladen, gesamt) => {

            if (meine === ladeMarke) {
                ladenFortschritt(geladen, gesamt);
            }

        });

    } catch (fehler) {

        if (meine !== ladeMarke) {
            return;
        }

        ladenMelden(ladefehlerText(fehler, m));

        return;

    }

    if (meine !== ladeMarke) {
        return;
    }

    let objekt;
    let zusatz = { schnitte: [], ansichten: [] };

    try {

        ladenZeigen("Rhino-Datei wird ausgepackt…");

        // Reihenfolge ist hier wichtig: beide Leser ÜBERTRAGEN den
        // Puffer in ihren Worker (postMessage mit Transfer-Liste),
        // danach ist er hier leer. rhino-zusatz.js schickt ihn
        // deshalb zurück; der Rhino3dmLoader behält ihn.
        const ergebnis = await zusatzLesen(puffer);

        zusatz = { schnitte: ergebnis.schnitte, ansichten: ergebnis.ansichten };

        objekt = await betrachterModul.rhinoDateiLesen(ergebnis.puffer);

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

    // Schnittebenen und gespeicherte Ansichten reicht der
    // Rhino3dmLoader nicht durch - sie kommen aus rhino-zusatz.js
    // (oben gelesen, bevor der Loader den Puffer übernahm).
    ansichtenLeisteBauen(zusatz.ansichten);
    schnitteLeisteBauen(zusatz.schnitte);

    if (info.punkte > 0) {

        document.getElementById("btPunkteFeld").classList.remove("hidden");
        betrachter.punktgroesseSetzen(Number(document.getElementById("btPunkte").value));

    }

    vorschauSichern(m, meine);

}

// Ein abgebrochener fetch() wirft einen TypeError ohne Status -
// im Browser steht dann nur "NetworkError when attempting to fetch
// resource" bzw. "Failed to fetch". Das sagt niemandem etwas, und bei
// den Modellen hat es fast immer dieselbe Ursache: die Datei ist zu
// gross für den Weg durch den Proxy. Deshalb hier ein Satz, mit dem
// sich etwas anfangen lässt, samt der Grösse der Datei.
function ladefehlerText(fehler, modell) {

    if (fehler.message === "ANMELDUNG") {
        return "Zum Anschauen braucht es die Anmeldung an der Nextcloud (Zahnrad oben).";
    }

    if (fehler.message === "NICHT_GEFUNDEN") {
        return "Die Datei liegt nicht mehr im Ordner. Oben rechts nachsehen lassen.";
    }

    if (fehler instanceof TypeError) {
        return `Die Verbindung brach ab, während die Datei geladen wurde`
            + (modell.groesse ? ` (${formatGroesse(modell.groesse)})` : "")
            + ". Bei grossen Modellen liegt das am Proxy zwischen Browser und Nextcloud.";
    }

    return "Die Datei konnte nicht geladen werden: " + fehler.message;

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

// --- Leiste am rechten Rand ---
//
// Ansichten als Bildchen statt als Namen: wer das Modell zum ersten
// Mal sieht, erkennt daran, wo er landet, bevor er klickt. Die
// Bildchen entstehen, indem die Szene einmal aus jeder Kamera
// gezeichnet wird - das dauert je Ansicht einen Bildschlag, deshalb
// stehen die Kacheln sofort da und bekommen ihr Bild nachgereicht.

let gewaehlterSchnitt = null;

function kachel(inhalt, name, index, art, aktiv = false) {

    return `
        <button type="button" class="bt-kachel${aktiv ? " aktiv" : ""}" data-${art}="${index}" title="${escapeHtml(name)}">
            ${inhalt}
            <span class="bt-kachel-name">${escapeHtml(name)}</span>
        </button>
    `;

}

function ansichtenLeisteBauen(ansichten) {

    aktuelleAnsichten = ansichten || [];

    const kasten = document.getElementById("btAnsichten");

    kasten.classList.toggle("hidden", aktuelleAnsichten.length === 0);

    if (aktuelleAnsichten.length === 0) {
        return;
    }

    const platzhalter = `<span class="bt-kachel-icon">${icon("modell")}</span>`;

    kasten.innerHTML = kachel(platzhalter, "Gesamt", -1, "ansicht", true)
        + aktuelleAnsichten.map((a, i) => kachel(platzhalter, a.name, i, "ansicht")).join("");

    kasten.querySelectorAll("[data-ansicht]").forEach(knopf => {

        knopf.addEventListener("click", () => {

            const nummer = Number(knopf.dataset.ansicht);

            if (nummer < 0) {
                betrachter?.ansichtZuruecksetzen();
            } else {
                betrachter?.ansichtSetzen(aktuelleAnsichten[nummer]);
            }

            kasten.querySelectorAll(".bt-kachel").forEach(k => k.classList.remove("aktiv"));
            knopf.classList.add("aktiv");

        });

    });

    bildchenNachreichen(kasten);

}

// Ein Bildchen je Kachel, mit einem Bildschlag Pause dazwischen -
// sonst stünde die Oberfläche bei einer Datei mit vielen Ansichten
// kurz still.
async function bildchenNachreichen(kasten) {

    const meine = ladeMarke;

    for (const knopf of kasten.querySelectorAll("[data-ansicht]")) {

        await new Promise(weiter => requestAnimationFrame(weiter));

        if (meine !== ladeMarke || !betrachter) {
            return;
        }

        const nummer = Number(knopf.dataset.ansicht);

        let bild = null;

        try {
            bild = nummer < 0
                ? betrachter.gesamtBild()
                : betrachter.ansichtsBild(aktuelleAnsichten[nummer]);
        } catch (fehler) {
            console.warn("Bildchen der Ansicht nicht erzeugbar:", fehler);
        }

        if (bild) {
            knopf.querySelector(".bt-kachel-icon")?.replaceWith(
                Object.assign(document.createElement("img"), { src: bild, alt: "" })
            );
        }

    }

}

function schnitteLeisteBauen(ausDatei) {

    aktuelleSchnitte = ausDatei || [];
    gewaehlterSchnitt = null;

    const kasten = document.getElementById("btSchnitte");

    kasten.classList.toggle("hidden", aktuelleSchnitte.length === 0);
    betrachter?.schnittSetzen(null);

    if (aktuelleSchnitte.length === 0) {
        return;
    }

    const symbol = `<span class="bt-kachel-icon">${icon("schnitt", "ic")}</span>`;

    kasten.innerHTML = aktuelleSchnitte
        .map((s, i) => kachel(symbol, s.name, i, "schnitt"))
        .join("")
        + `<button type="button" class="bt-drehen hidden" id="btSchnittDrehen"
                   title="Die jeweils andere Hälfte behalten">andere Seite</button>`;

    kasten.querySelectorAll("[data-schnitt]").forEach(knopf => {

        knopf.addEventListener("click", () => {

            const nummer = Number(knopf.dataset.schnitt);
            const schonAn = knopf.classList.contains("aktiv");

            kasten.querySelectorAll(".bt-kachel").forEach(k => k.classList.remove("aktiv"));

            if (schonAn) {
                // Nochmals auf dieselbe Kachel: Schnitt wieder aus.
                gewaehlterSchnitt = null;
                betrachter?.schnittSetzen(null);
            } else {
                gewaehlterSchnitt = { ...aktuelleSchnitte[nummer], umgedreht: false };
                betrachter?.schnittSetzen(gewaehlterSchnitt);
                knopf.classList.add("aktiv");
            }

            kasten.querySelector("#btSchnittDrehen").classList.toggle("hidden", !gewaehlterSchnitt);
            schnittReglerZeigen(gewaehlterSchnitt);

        });

    });

    kasten.querySelector("#btSchnittDrehen").addEventListener("click", () => {

        if (!gewaehlterSchnitt) {
            return;
        }

        gewaehlterSchnitt.umgedreht = !gewaehlterSchnitt.umgedreht;
        gewaehlterSchnitt.versatz = schnittVersatz(Number(document.getElementById("btSchnittPos").value));
        betrachter.schnittSetzen(gewaehlterSchnitt);

    });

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

// Vorschaubild für die Übersicht - das Einzige, was dieser Bereich auf
// die Nextcloud schreibt. Nur einmal pro Modell, und nur, wenn noch
// keines daliegt.
async function vorschauSichern(m, meine) {

    if (istDemo() || vorschauUrls.get(m.vorschauPfad)) {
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

        await dateiAblegen(m.vorschauPfad, new File([blob], `${m.id}.jpg`, { type: "image/jpeg" }));

        vorschauUrls.set(m.vorschauPfad, URL.createObjectURL(blob));

    } catch (fehler) {

        // Eine fehlende Vorschau ist ein Schönheitsfehler, kein Grund
        // für eine Meldung mitten im Anschauen.
        console.warn("Vorschau konnte nicht gespeichert werden:", fehler);

    }

}

// --- Objekte auswählen und ausblenden ---
//
// Linksklick wählt aus. Rechts bleibt dem Verschieben vorbehalten -
// OrbitControls verschiebt die Ansicht damit, eine zweite Bedeutung
// auf derselben Taste wäre immer ein Ratespiel.
//
// Als Klick zählt nur, wer den Zeiger dabei praktisch nicht bewegt
// hat; sonst war es ein Drehen und es soll nichts ausgewählt werden.

const ZIEH_SCHWELLE = 5; // Bildpunkte

let zeigerStart = null;
let ausgewaehltes = null;

function auswahlAnmelden() {

    const buehne = document.getElementById("btBuehne");

    // Die Bedienelemente (Leiste, Fusszeile, Ebenenliste) liegen
    // innerhalb der Bühne, ihre Klicks steigen also hier herauf. Ohne
    // diese Prüfung hob ein Klick auf "Ausblenden" zuerst die Auswahl
    // auf - und der Knopf fand danach nichts mehr zum Ausblenden.
    const aufLeinwand = event => event.target instanceof HTMLCanvasElement;

    buehne.addEventListener("pointerdown", event => {
        zeigerStart = event.button === 0 && aufLeinwand(event)
            ? { x: event.clientX, y: event.clientY }
            : null;
    });

    buehne.addEventListener("pointerup", event => {

        if (event.button !== 0 || !zeigerStart || !betrachter || !aufLeinwand(event)) {
            return;
        }

        const gezogen = Math.hypot(event.clientX - zeigerStart.x, event.clientY - zeigerStart.y) > ZIEH_SCHWELLE;

        zeigerStart = null;

        if (gezogen) {
            return; // war ein Drehen
        }

        const treffer = betrachter.objektBeiZeiger(event.clientX, event.clientY);

        if (!treffer) {
            auswahlAufheben();
            return;
        }

        ausgewaehltes = treffer;
        betrachter.auswaehlen(treffer.objekt, treffer.punkt);
        auswahlAnzeigen();

    });

    document.getElementById("btAusblenden").addEventListener("click", () => {
        betrachter?.objektVerstecken(ausgewaehltes?.objekt);
        auswahlAufheben();
        wiederZeigenNachfuehren();
    });

    document.getElementById("btNurDieses").addEventListener("click", () => {
        betrachter?.nurDiesesZeigen(ausgewaehltes?.objekt);
        auswahlAnzeigen();
        wiederZeigenNachfuehren();
    });

    document.getElementById("btAuswahlWeg").addEventListener("click", auswahlAufheben);

    document.getElementById("btWiederZeigen").addEventListener("click", () => {
        betrachter?.wiederZeigen();
        wiederZeigenNachfuehren();
    });

    document.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            auswahlAufheben();
        }
    });

}

function auswahlAnzeigen() {

    document.getElementById("btAuswahlName").textContent = ausgewaehltes?.name || "";
    document.getElementById("btAuswahl").classList.toggle("hidden", !ausgewaehltes);

}

function auswahlAufheben() {

    ausgewaehltes = null;
    betrachter?.auswahlAufheben();
    auswahlAnzeigen();

}

function wiederZeigenNachfuehren() {

    const knopf = document.getElementById("btWiederZeigen");
    const anzahl = betrachter?.anzahlVersteckt() || 0;

    knopf.classList.toggle("hidden", anzahl === 0);
    knopf.textContent = anzahl === 1
        ? "1 ausgeblendetes Objekt wieder zeigen"
        : `${formatAnzahl(anzahl)} ausgeblendete Objekte wieder zeigen`;

}

// --- Schnitt verschieben ---
//
// Null ist die Lage, die in der Rhino-Datei steht; der Regler
// verschiebt von dort aus vor und zurück. Er startet deshalb in der
// Mitte, nicht am Rand.

let schnittVon = 0;
let schnittBis = 0;

function schnittReglerAnmelden() {

    document.getElementById("btSchnittPos").addEventListener("input", event => {

        const versatz = schnittVersatz(Number(event.target.value));

        betrachter?.schnittNachfuehren(versatz);
        document.getElementById("btSchnittWert").textContent = versatz.toLocaleString("de-CH", { maximumFractionDigits: 1 });

    });

}

// Der Regler läuft von 0 bis 1000 und hat die 0 des Modells bei 500.
function schnittVersatz(reglerwert) {

    const anteil = (reglerwert - 500) / 500;

    return anteil >= 0 ? anteil * schnittBis : -anteil * schnittVon;

}

function schnittReglerZeigen(angabe) {

    const regler = document.getElementById("btSchnittRegler");

    if (!angabe || !betrachter) {
        regler.classList.add("hidden");
        return;
    }

    const bereich = betrachter.schnittBereich(angabe);

    schnittVon = bereich.von;
    schnittBis = bereich.bis;

    document.getElementById("btSchnittPos").value = "500";
    document.getElementById("btSchnittWert").textContent = "0";

    regler.classList.remove("hidden");

}

// --- Ladeanzeige ---

let letzteFortschrittszeit = 0;

function ladenZeigen(text) {

    letzteFortschrittszeit = 0;
    document.getElementById("btLaden").classList.remove("hidden");
    document.getElementById("btLadenText").textContent = text;
    document.getElementById("btBalken").style.width = "0%";

}

// Die Rückmeldung kommt pro Netzpaket - bei einer grossen Datei sind
// das einige tausend Aufrufe. Höchstens zehnmal je Sekunde anfassen.
function ladenFortschritt(geladen, gesamt) {

    const jetztMs = performance.now();
    const fertig = gesamt && geladen >= gesamt;

    if (!fertig && jetztMs - letzteFortschrittszeit < 100) {
        return;
    }

    letzteFortschrittszeit = jetztMs;

    const prozent = gesamt ? Math.min(100, Math.round((geladen / gesamt) * 100)) : 0;

    document.getElementById("btLadenText").textContent = gesamt
        ? `Modell wird geladen… ${prozent} % (${formatGroesse(geladen)} von ${formatGroesse(gesamt)})`
        : `Modell wird geladen… ${formatGroesse(geladen)}`;

    document.getElementById("btBalken").style.width = prozent + "%";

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

    if (!m) {
        return;
    }

    try {

        const blob = await anhangHolen(m.pfad);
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
window.modellOeffnen = modellOeffnen;
window.betrachterSchliessen = betrachterSchliessen;
window.ebenenUmschalten = ebenenUmschalten;
window.ansichtZuruecksetzen = ansichtZuruecksetzen;
window.vollbildUmschalten = vollbildUmschalten;
window.modellHerunterladen = modellHerunterladen;
window.hilfeOeffnen = hilfeOeffnen;
window.hilfeSchliessen = hilfeSchliessen;

init();
