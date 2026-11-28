import {
    liste,
    zustandText
} from "../shared/speicher.js";
import "../shared/zugang.js"; // Anmeldedialog, hängt sich selbst ein
import {
    bekannteNamenAbonnieren,
    namenAusText,
    namenEntfernen,
    namenHinzufuegen,
    namensKandidaten,
    normalisieren,
    tokenisieren
} from "../shared/namen.js";

// ============================================================
// Kalender im Stil der Apple-Kalender-App: Tag / Woche / Monat,
// blättern, Ereignis antippen zum Bearbeiten, ziehen zum Verschieben.
//
// Daten: ereignisse.json auf Nextcloud (siehe shared/speicher.js).
// Ein Eintrag:
//   { id, titel, vonDatum, bisDatum, ganztags, vonZeit, bisZeit,
//     notiz, typ, updatedAt }
// "typ" ist "aufenthalt" | "arbeit" | "ereignis" und bestimmt, wie der
// Balken gezeichnet wird. Aeltere Eintraege haben statt dessen noch ein
// "farbe"-Feld; das bleibt in den Daten stehen und wird beim Anzeigen
// uebersetzt (siehe ereignisTyp).
// vonZeit/bisZeit sind "HH:MM" und nur bei ganztags === false gesetzt,
// mehrtaegige Ereignisse haben vonDatum < bisDatum (beide inklusive).
// Eintraege mit projektId stammen aus dem Projekte-Modul und werden
// hier bewusst nicht angezeigt.
//
// Personen werden NICHT mehr gespeichert, sondern bei Bedarf aus den
// Ereignistiteln erkannt (shared/namen.js). Menueplan und
// Einkaufsliste lesen dieselbe Datei und erkennen sie genauso - es gibt
// also keine abgeleiteten Daten mehr, die auseinanderlaufen koennten.
// ============================================================

const WOCHENTAGE_KURZ = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const WOCHENTAGE_LANG = [
    "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"
];
const MONATE = [
    "Januar", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember"
];

// Es gibt nur noch eine Farbe - die Ereignisse unterscheiden sich durch
// die Fuellung ihres Balkens.
const TYPEN = [
    { id: "aufenthalt", stil: "gefuellt" },  // dunkel gefuellt, heller Text
    { id: "arbeit", stil: "getoent" },       // leicht getoent, dunkler Text
    { id: "ereignis", stil: "kontur" }       // weiss mit Rahmen
];

const TYP_IDS = TYPEN.map(typ => typ.id);
const STANDARD_TYP = "arbeit";
const PERSONEN_TYP = "aufenthalt"; // Vorgabe, wenn im Titel Namen erkannt wurden

// Aeltere Eintraege haben statt "typ" noch eine Farbe. "rot" war die
// Vorgabe fuer Ereignisse mit erkannten Personen - daraus wird ein
// Aufenthalt; alles uebrige war Taubenblau und wird zur Arbeit.
const ALTE_FARBE_ZU_TYP = { rot: PERSONEN_TYP };
const RASTER_MINUTEN = 15;    // Einrasten beim Ziehen und beim Neuanlegen

// Fenster, in dem "personen" automatisch nachgeführt wird. Bewusst enger
// als das geladene Fenster, damit alte Einträge weit in der Vergangenheit
// unangetastet bleiben.
const SYNC_VON_TAGE = -30;
const SYNC_BIS_TAGE = 400;

const heute = new Date();
heute.setHours(0, 0, 0, 0);

let ansicht = "woche";          // "tag" | "woche" | "monat"
let anker = new Date(heute);    // Datum, das die angezeigte Periode bestimmt
let gewaehlterTag = datumZuId(heute);

let ereignisseRoh = [];
let gelernteNamen = [];

// Angeklicktes Ereignis: einmal klicken wählt aus (Griffe erscheinen,
// Entfernen-Taste löscht), erst der zweite Klick öffnet den Editor.
let ausgewaehltesEreignis = null;

let ereignisSammlung = null;

let buehneEl, periodeEl, segmentEl, statusEl, miniEl, demnaechstEl;

// ============================================================
// Datum- und Zeit-Helfer
// ============================================================

function pad(n) {
    return String(n).padStart(2, "0");
}

function datumZuId(datum) {
    return `${datum.getFullYear()}-${pad(datum.getMonth() + 1)}-${pad(datum.getDate())}`;
}

function idZuDatum(id) {
    const [jahr, monat, tag] = String(id).split("-").map(Number);
    return new Date(jahr, monat - 1, tag);
}

function tagePlus(datum, n) {
    const neu = new Date(datum);
    neu.setDate(neu.getDate() + n);
    neu.setHours(0, 0, 0, 0);
    return neu;
}

function idPlus(id, n) {
    return datumZuId(tagePlus(idZuDatum(id), n));
}

// Über Sommer-/Winterzeit hinweg zuverlässig: auf Mittag normieren, damit
// der 23- bzw. 25-Stunden-Tag nicht zu einem Rundungsfehler führt.
function tageZwischen(aId, bId) {
    const a = idZuDatum(aId);
    const b = idZuDatum(bId);
    a.setHours(12, 0, 0, 0);
    b.setHours(12, 0, 0, 0);
    return Math.round((b - a) / 86400000);
}

function montagDerWoche(datum) {
    const versatz = (datum.getDay() + 6) % 7; // Mo=0 ... So=6
    return tagePlus(datum, -versatz);
}

function istHeute(id) {
    return id === datumZuId(heute);
}

function istWochenende(id) {
    const wt = idZuDatum(id).getDay();
    return wt === 0 || wt === 6;
}

function minutenAusZeit(zeit) {

    const treffer = /^(\d{1,2}):(\d{2})$/.exec(String(zeit || ""));

    if (!treffer) {
        return null;
    }

    return Math.min(1440, Number(treffer[1]) * 60 + Number(treffer[2]));

}

function zeitAusMinuten(minuten) {
    const m = Math.max(0, Math.min(1440, Math.round(minuten)));
    return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
}

function escapeHtml(text) {

    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

}

function istHandy() {
    return window.matchMedia("(max-width: 899px)").matches;
}

// ============================================================
// Start
// ============================================================

function init() {

    buehneEl = document.getElementById("kalBuehne");
    periodeEl = document.getElementById("kalPeriode");
    segmentEl = document.getElementById("kalSegment");
    statusEl = document.getElementById("kalStatus");
    miniEl = document.getElementById("kalMini");
    demnaechstEl = document.getElementById("kalDemnaechst");

    ansicht = localStorage.getItem("kalenderAnsicht") || (istHandy() ? "tag" : "woche");

    if (!["tag", "woche", "monat"].includes(ansicht)) {
        ansicht = "woche";
    }

    document.getElementById("kalZurueck").addEventListener("click", () => blaettern(-1));
    document.getElementById("kalVor").addEventListener("click", () => blaettern(1));
    document.getElementById("kalHeute").addEventListener("click", heuteAnzeigen);
    document.getElementById("kalNeu").addEventListener("click", () => neuesEreignis());
    document.getElementById("kalNeuHandy").addEventListener("click", () => neuesEreignis());
    document.getElementById("kalHilfe").addEventListener("click", hilfeOeffnen);
    document.getElementById("kalHilfeZu").addEventListener("click", hilfeSchliessen);

    seitenleisteVerdrahten();

    segmentEl.addEventListener("click", e => {

        const knopf = e.target.closest("button[data-ansicht]");

        if (knopf) {
            ansichtSetzen(knopf.dataset.ansicht);
        }

    });

    editorVerdrahten();
    interaktionVerdrahten();

    window.addEventListener("keydown", aufTaste);
    window.matchMedia("(max-width: 899px)").addEventListener("change", () => render());

    abonniereDaten();
    render();

}

function abonniereDaten() {

    ereignisSammlung = liste("ereignisse");

    ereignisSammlung.beiAenderung((eintraege, zustand) => {
        ereignisseRoh = eintraege;
        statusAnzeigen(zustand);
        datenGeaendert();
    });

    bekannteNamenAbonnieren(namen => {
        gelernteNamen = [...namen].sort((a, b) => a.localeCompare(b, "de"));
        datenGeaendert();
    });

    ereignisSammlung.start();

}

// Die Namen, gegen die erkannt wird. Frueher kam hier noch zusammen, was
// in den Tageseintraegen stand - seit dem Umzug auf Nextcloud ist die
// gelernte Liste die einzige Quelle.
function erkennungsNamen() {
    return gelernteNamen;
}

function statusAnzeigen(zustand) {

    if (!statusEl) {
        return;
    }

    const text = zustandText(zustand);

    statusEl.textContent = text;
    statusEl.classList.toggle("warnung", ["fehler", "offline", "format", "leer", "anmeldung"].includes(zustand));

}

function datenGeaendert() {

    render();
    overlaysAktualisieren();

}

function fehlerMelden(text, fehler) {

    console.error(text + ":", fehler);

    let box = document.getElementById("kalFehlerbanner");

    if (!box) {
        box = document.createElement("div");
        box.id = "kalFehlerbanner";
        box.className = "kal-fehlerbanner";
        document.body.appendChild(box);
    }

    box.textContent = text + ".";
    clearTimeout(box.dataset.timer);
    box.dataset.timer = setTimeout(() => box.remove(), 6000);

}

// ============================================================
// Ereignis-Modell
// ============================================================

// Vereinheitlicht ein Firestore-Dokument (oder eine alte Tagesnotiz) zu
// der Form, mit der die Oberfläche arbeitet.
function normalisiert(roh) {

    const vonId = roh.vonDatum;
    let bisId = roh.bisDatum || roh.vonDatum;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(vonId || "")) {
        return null;
    }

    if (tageZwischen(vonId, bisId) < 0) {
        bisId = vonId;
    }

    const ganztags = roh.ganztags !== false;
    const vonMin = ganztags ? 0 : (minutenAusZeit(roh.vonZeit) ?? 9 * 60);
    const bisMinRoh = ganztags ? 1440 : (minutenAusZeit(roh.bisZeit) ?? vonMin + 60);

    return {
        id: roh.id,
        titel: String(roh.titel || "").trim() || "(ohne Titel)",
        notiz: String(roh.notiz || ""),
        vonId,
        bisId,
        ganztags,
        vonMin,
        bisMin: Math.max(bisMinRoh, vonMin + 5),
        typ: TYP_IDS.includes(roh.typ) ? roh.typ : null,
        altFarbe: typeof roh.farbe === "string" ? roh.farbe : null
    };

}

// Alle anzuzeigenden Ereignisse: echte Ereignisse (ohne die vom
// Projekte-Modul gespiegelten) plus die alten Tagesnotizen.
function alleEreignisse() {

    const liste = [];

    ereignisseRoh.forEach(roh => {

        if (roh.projektId || String(roh.id).startsWith("projekt-")) {
            return;
        }

        const e = normalisiert(roh);

        if (!e) {
            return;
        }

        if (zugVorschau && zugVorschau.id === e.id) {
            liste.push({ ...e, vonId: zugVorschau.vonId, bisId: zugVorschau.bisId });
            return;
        }

        liste.push(e);

    });

    return liste;

}

// Die Art eines Ereignisses: ausdrücklich gesetzt, sonst aus der alten
// Farbe bzw. aus den im Titel erkannten Namen abgeleitet.
function ereignisTyp(e) {

    if (e.typ) {
        return e.typ;
    }

    if (ALTE_FARBE_ZU_TYP[e.altFarbe]) {
        return ALTE_FARBE_ZU_TYP[e.altFarbe];
    }

    return namenAusText(e.titel, erkennungsNamen()).length > 0 ? PERSONEN_TYP : STANDARD_TYP;

}

// Klasse für die Darstellung: gefuellt | getoent | kontur.
function ereignisStil(e) {

    const typ = ereignisTyp(e);

    return (TYPEN.find(t => t.id === typ) || TYPEN[1]).stil;

}

// Mehrtägiges oder ganztägiges Ereignis -> waagrechter Balken.
function istBalken(e) {
    return e.ganztags || e.vonId !== e.bisId;
}

function ereignisseAmTag(liste, tagId) {
    return liste.filter(e => tageZwischen(e.vonId, tagId) >= 0 && tageZwischen(tagId, e.bisId) >= 0);
}

function nachZeitSortiert(liste) {

    return [...liste].sort((a, b) => {

        if (istBalken(a) !== istBalken(b)) {
            return istBalken(a) ? -1 : 1;
        }

        return a.vonMin - b.vonMin || a.titel.localeCompare(b.titel, "de");

    });

}

// Weist waagrechten Balken Zeilen ("lanes") zu, so dass sich keine zwei
// Balken in derselben Zeile überlappen.
function zeilenZuweisen(balken) {

    const sortiert = [...balken].sort((a, b) =>
        a.vonIdx - b.vonIdx ||
        (b.bisIdx - b.vonIdx) - (a.bisIdx - a.vonIdx) ||
        String(a.e.id).localeCompare(String(b.e.id))
    );

    const belegt = [];

    sortiert.forEach(b => {

        let zeile = 0;

        while (
            belegt[zeile] &&
            belegt[zeile].some(([von, bis]) => !(b.bisIdx < von || b.vonIdx > bis))
        ) {
            zeile += 1;
        }

        belegt[zeile] = belegt[zeile] || [];
        belegt[zeile].push([b.vonIdx, b.bisIdx]);
        b.zeile = zeile;

    });

    return sortiert;

}

// Nebeneinander-Layout für sich überschneidende Termine in einer
// Tagesspalte (gleiche Logik wie in Apple Kalender: Cluster bilden,
// innerhalb des Clusters Spalten vergeben).
function spaltenZuweisen(termine) {

    const sortiert = [...termine].sort((a, b) => a.vonMin - b.vonMin || b.bisMin - a.bisMin);
    const gruppen = [];
    let aktuell = [];
    let maxEnde = -1;

    sortiert.forEach(t => {

        if (aktuell.length && t.vonMin >= maxEnde) {
            gruppen.push(aktuell);
            aktuell = [];
            maxEnde = -1;
        }

        aktuell.push(t);
        maxEnde = Math.max(maxEnde, t.bisMin);

    });

    if (aktuell.length) {
        gruppen.push(aktuell);
    }

    gruppen.forEach(gruppe => {

        const spalten = [];

        gruppe.forEach(t => {

            let platziert = false;

            for (let i = 0; i < spalten.length; i += 1) {

                const letzter = spalten[i][spalten[i].length - 1];

                if (letzter.bisMin <= t.vonMin) {
                    spalten[i].push(t);
                    t.spalte = i;
                    platziert = true;
                    break;
                }

            }

            if (!platziert) {
                t.spalte = spalten.length;
                spalten.push([t]);
            }

        });

        gruppe.forEach(t => { t.spaltenAnzahl = spalten.length; });

    });

    return sortiert;

}

// ============================================================
// Rendern
// ============================================================

function render() {

    const scrollMerken = document.getElementById("kalZeitScroll")?.scrollTop;

    kopfAktualisieren();

    if (ansicht === "monat") {
        renderMonat();
    } else {
        renderZeitraster(ansicht === "tag" ? [datumZuId(anker)] : wochenTage());
    }

    auswahlAnzeigen();

    const scrollEl = document.getElementById("kalZeitScroll");

    if (scrollEl) {
        // Beim ersten Aufbau wie bei Apple auf den Morgen scrollen.
        scrollEl.scrollTop = scrollMerken ?? Math.max(0, stundenHoehe(scrollEl) * 7.5);
    }

}

function stundenHoehe(scrollEl) {
    const spalte = scrollEl.querySelector(".kal-tagspalte");
    return spalte ? spalte.offsetHeight / 24 : 46;
}

function wochenTage() {

    const montag = montagDerWoche(anker);

    return Array.from({ length: 7 }, (_, i) => datumZuId(tagePlus(montag, i)));

}

function kopfAktualisieren() {

    [...segmentEl.querySelectorAll("button")].forEach(b => {
        b.classList.toggle("aktiv", b.dataset.ansicht === ansicht);
    });

    periodeEl.textContent = periodenTitel();

    seitenleisteAktualisieren();

}

// ============================================================
// Seitenleiste (nur am Browser): Mini-Monat zum Springen und die
// nächsten Termine. Beides ändert nichts an den Daten.
// ============================================================

function seitenleisteVerdrahten() {

    miniEl?.addEventListener("click", e => {

        const pfeil = e.target.closest("[data-mini]");

        if (pfeil) {
            // Tag auf höchstens 28 begrenzen, damit der Sprung nicht im
            // nächsten Monat landet (31. März + 1 Monat = 1. Mai).
            anker = new Date(
                anker.getFullYear(),
                anker.getMonth() + Number(pfeil.dataset.mini),
                Math.min(anker.getDate(), 28)
            );
            anker.setHours(0, 0, 0, 0);
            render();
            return;
        }

        const tag = e.target.closest("[data-datum]");

        if (tag) {
            zuDatumSpringen(tag.dataset.datum);
        }

    });

    demnaechstEl?.addEventListener("click", e => {

        const zeile = e.target.closest("[data-datum]");

        if (zeile) {
            zuDatumSpringen(zeile.dataset.datum);
        }

    });

}

function zuDatumSpringen(id) {

    anker = idZuDatum(id);
    gewaehlterTag = id;
    render();

}

// Der Zeitraum, den die Hauptansicht gerade zeigt - im Mini-Monat
// leicht hinterlegt.
function sichtbarerBereich() {

    if (ansicht === "tag") {
        const id = datumZuId(anker);
        return [id, id];
    }

    if (ansicht === "woche") {
        const montag = montagDerWoche(anker);
        return [datumZuId(montag), datumZuId(tagePlus(montag, 6))];
    }

    return [
        datumZuId(new Date(anker.getFullYear(), anker.getMonth(), 1)),
        datumZuId(new Date(anker.getFullYear(), anker.getMonth() + 1, 0))
    ];

}

function seitenleisteAktualisieren() {

    if (!miniEl || !demnaechstEl) {
        return;
    }

    renderMiniMonat();
    renderDemnaechst();

}

function renderMiniMonat() {

    const jahr = anker.getFullYear();
    const monat = anker.getMonth();
    const start = montagDerWoche(new Date(jahr, monat, 1));
    const [sichtVon, sichtBis] = sichtbarerBereich();

    const pfeil = (richtung, symbol, beschriftung) => `
        <button type="button" class="icon-btn" data-mini="${richtung}" aria-label="${beschriftung}">
            <svg class="ic ic-klein"><use href="../shared/icons.svg#${symbol}"></use></svg>
        </button>
    `;

    const zellen = Array.from({ length: 42 }, (_, i) => {

        const d = tagePlus(start, i);
        const id = datumZuId(d);

        const klassen = [
            "kal-mini-tag",
            d.getMonth() !== monat ? "ausserhalb" : "",
            istHeute(id) ? "heute" : "",
            id >= sichtVon && id <= sichtBis ? "sichtbar" : ""
        ].filter(Boolean).join(" ");

        return `<button type="button" class="${klassen}" data-datum="${id}">${d.getDate()}</button>`;

    }).join("");

    miniEl.innerHTML = `
        <div class="kal-mini-kopf">
            <span>${MONATE[monat]} ${jahr}</span>
            ${pfeil(-1, "pfeil-links", "Monat zurück")}
            ${pfeil(1, "pfeil-rechts", "Monat vor")}
        </div>
        <div class="kal-mini-raster">
            ${["M", "D", "M", "D", "F", "S", "S"].map(w => `<span class="kal-mini-wt">${w}</span>`).join("")}
            ${zellen}
        </div>
    `;

}

function renderDemnaechst() {

    const abId = datumZuId(heute);

    const eintraege = alleEreignisse()
        .filter(e => tageZwischen(abId, e.bisId) >= 0)
        .sort((a, b) =>
            a.vonId.localeCompare(b.vonId) ||
            a.vonMin - b.vonMin ||
            a.titel.localeCompare(b.titel, "de"))
        .slice(0, 5);

    demnaechstEl.innerHTML = eintraege.length
        ? eintraege.map(e => {

            const d = idZuDatum(e.vonId);

            return `
                <button type="button" class="kal-dn-zeile" data-datum="${e.vonId}">
                    <span class="kal-dn-tag">${WOCHENTAGE_KURZ[(d.getDay() + 6) % 7]} ${d.getDate()}.</span>
                    <span class="kal-dn-text">
                        <span class="kal-dn-titel">${escapeHtml(e.titel)}</span>
                        <span class="kal-dn-zeit">${istBalken(e) ? "ganztägig" : zeitAusMinuten(e.vonMin)}</span>
                    </span>
                </button>
            `;

        }).join("")
        : `<p class="hinweis-text">Nichts geplant.</p>`;

}

function periodenTitel() {

    // Auf dem Handy bleibt die Jahreszahl weg - sonst passt der grosse
    // Titel nicht auf eine Zeile.
    const jahrAn = !istHandy();

    if (ansicht === "tag") {

        const d = anker;
        const wt = WOCHENTAGE_LANG[(d.getDay() + 6) % 7];

        return `${wt}, ${d.getDate()}. ${MONATE[d.getMonth()]}` +
            (jahrAn ? ` ${d.getFullYear()}` : "");

    }

    if (ansicht === "monat") {
        return `${MONATE[anker.getMonth()]} ${anker.getFullYear()}`;
    }

    const montag = montagDerWoche(anker);
    const sonntag = tagePlus(montag, 6);

    if (montag.getFullYear() !== sonntag.getFullYear()) {
        return `${montag.getDate()}. ${MONATE[montag.getMonth()].slice(0, 3)}. ${montag.getFullYear()} – ` +
            `${sonntag.getDate()}. ${MONATE[sonntag.getMonth()].slice(0, 3)}. ${sonntag.getFullYear()}`;
    }

    const jahr = jahrAn ? ` ${sonntag.getFullYear()}` : "";

    if (montag.getMonth() === sonntag.getMonth()) {
        return `${montag.getDate()}.–${sonntag.getDate()}. ${MONATE[sonntag.getMonth()]}${jahr}`;
    }

    return `${montag.getDate()}. ${MONATE[montag.getMonth()].slice(0, 3)}. – ` +
        `${sonntag.getDate()}. ${MONATE[sonntag.getMonth()]}${jahr}`;

}

// --- Tages- und Wochenansicht ---

function renderZeitraster(tagIds) {

    const liste = alleEreignisse();
    const spalten = tagIds.length;
    const vonId = tagIds[0];
    const bisId = tagIds[tagIds.length - 1];

    zeitrasterTage = tagIds;

    const kopfHtml = `<div class="kal-zeitspalte-kopf"></div>` + tagIds.map(id => {

        const d = idZuDatum(id);
        const klassen = [
            "kal-tagkopf",
            istHeute(id) ? "heute" : "",
            istWochenende(id) ? "wochenende" : ""
        ].filter(Boolean).join(" ");

        return `
            <div class="${klassen}" data-datum="${id}" data-tagkopf="1">
                <span>${WOCHENTAGE_KURZ[(d.getDay() + 6) % 7]}</span>
                <span class="kal-tagzahl">${d.getDate()}</span>
            </div>
        `;

    }).join("");

    const ganztagsHtml = ganztagsBereichHtml(liste, tagIds);

    const stundenHtml =
        `<div class="kal-stundenspalte">` +
        Array.from({ length: 23 }, (_, i) => i + 1).map(h =>
            `<div class="kal-stundenlabel" style="top:${(h / 24) * 100}%">${pad(h)}:00</div>`
        ).join("") +
        `</div>` +
        tagIds.map(id => renderTagspalte(liste, id)).join("");

    // Auf dem Handy bekommt die Tagesansicht die Woche als Leiste
    // darüber - damit man sieht, wo man ist, und mit einem Tipp wechselt.
    const leisteHtml = (ansicht === "tag" && istHandy())
        ? wochenleisteHtml(tagIds[0])
        : "";

    buehneEl.innerHTML = leisteHtml + `
        <div class="kal-zeit" style="--spalten:${spalten}">
            <div class="kal-zeit-scroll" id="kalZeitScroll">
                <div class="kal-kopfraster">${kopfHtml}</div>
                <div class="kal-ganztags">${ganztagsHtml}</div>
                <div class="kal-stundenraster">${stundenHtml}</div>
            </div>
        </div>
    `;

}

function wochenleisteHtml(tagId) {

    const montag = montagDerWoche(idZuDatum(tagId));

    const tage = Array.from({ length: 7 }, (_, i) => {

        const d = tagePlus(montag, i);
        const id = datumZuId(d);

        const klassen = [
            "kal-wl-tag",
            id === tagId ? "aktiv" : "",
            istHeute(id) ? "heute" : ""
        ].filter(Boolean).join(" ");

        return `
            <button type="button" class="${klassen}" data-wltag="${id}">
                <span class="kal-wl-wt">${WOCHENTAGE_KURZ[i]}</span>
                <span class="kal-wl-zahl">${d.getDate()}</span>
            </button>
        `;

    }).join("");

    return `<div class="kal-wochenleiste">${tage}</div>`;

}

// Ganztags-Zeile der Tages-/Wochenansicht. Eigene Funktion, weil sie
// während des Ziehens eines Balkens allein neu gezeichnet wird.
function ganztagsBereichHtml(liste, tagIds) {

    const spalten = tagIds.length;
    const vonId = tagIds[0];
    const bisId = tagIds[spalten - 1];

    // Balken (ganztägig/mehrtägig), auf das sichtbare Fenster zugeschnitten
    const balken = liste
        .filter(istBalken)
        .filter(e => tageZwischen(e.vonId, bisId) >= 0 && tageZwischen(vonId, e.bisId) >= 0)
        .map(e => ({
            e,
            vonIdx: Math.max(0, tageZwischen(vonId, e.vonId)),
            bisIdx: Math.min(spalten - 1, tageZwischen(vonId, e.bisId))
        }));

    const platziert = zeilenZuweisen(balken);
    const zeilen = Math.max(1, ...platziert.map(b => b.zeile + 1));

    return `<div class="kal-ganztags-label" style="grid-row:1 / span ${zeilen}">ganztägig</div>` +
        tagIds.map((id, i) =>
            `<div class="kal-ganztags-fuell" data-datum="${id}" style="grid-column:${i + 2};grid-row:1 / span ${zeilen}"></div>`
        ).join("") +
        platziert.map(b => `
            <div class="kal-balken ${ereignisStil(b.e)}"
                 data-id="${escapeHtml(b.e.id)}"
                 data-modus="tage"
                 style="grid-column:${b.vonIdx + 2} / span ${b.bisIdx - b.vonIdx + 1};grid-row:${b.zeile + 1}"
                 title="${escapeHtml(b.e.titel)}">
                <span class="kal-ev-titel">${escapeHtml(b.e.titel)}</span>
                ${balkenGriffeHtml(b, vonId)}
            </div>
        `).join("");

}

// Nur die Balken neu zeichnen - in Tag/Woche die Ganztags-Zeile, im
// Monat das Balkenraster. Wird beim Ziehen eines Balkens bei jeder
// Bewegung aufgerufen; alleEreignisse() liefert dann schon die
// Zieldaten (siehe zugVorschau).
function balkenNeuZeichnen() {

    const liste = alleEreignisse();

    if (ansicht === "monat" && monatsZustand) {
        monatsBalkenFuellen(liste, monatsZustand.start, monatsZustand.wochen);
    } else {
        const bereich = buehneEl.querySelector(".kal-ganztags");
        if (bereich) {
            bereich.innerHTML = ganztagsBereichHtml(liste, zeitrasterTage);
        }
    }

    auswahlAnzeigen();

    if (zug) {
        buehneEl.querySelectorAll(`[data-id="${CSS.escape(zug.ereignis.id)}"]`)
            .forEach(el => el.classList.add("zieht"));
    }

}

function renderTagspalte(liste, tagId) {

    const termine = spaltenZuweisen(
        ereignisseAmTag(liste, tagId).filter(e => !istBalken(e))
    );

    const jetztHtml = istHeute(tagId)
        ? `<div class="kal-jetzt" style="top:${((new Date().getHours() * 60 + new Date().getMinutes()) / 1440) * 100}%"></div>`
        : "";

    const termineHtml = termine.map(t => {

        const dauer = t.bisMin - t.vonMin;
        const breite = 100 / t.spaltenAnzahl;
        const links = breite * t.spalte;
        const zeitText = `${zeitAusMinuten(t.vonMin)} – ${zeitAusMinuten(t.bisMin)}`;

        return `
            <div class="kal-ereignis ${ereignisStil(t)} ${dauer < 45 ? "kurz" : ""}"
                 data-id="${escapeHtml(t.id)}"
                 data-modus="zeit"
                 style="top:${(t.vonMin / 1440) * 100}%;height:${(dauer / 1440) * 100}%;left:calc(${links}% + 2px);width:calc(${breite}% - 4px)"
                 title="${escapeHtml(zeitText + " " + t.titel)}">
                <span class="kal-ev-titel">${escapeHtml(t.titel)}</span>
                <span class="kal-ev-zeit">${zeitText}</span>
                <div class="kal-griff oben" data-modus="groesse-anfang"></div>
                <div class="kal-griff unten" data-modus="groesse-ende"></div>
            </div>
        `;

    }).join("");

    return `
        <div class="kal-tagspalte ${istHeute(tagId) ? "heute" : ""} ${istWochenende(tagId) ? "wochenende" : ""}" data-datum="${tagId}" data-spalte="1">
            ${jetztHtml}${termineHtml}
        </div>
    `;

}

// --- Monatsansicht ---

function renderMonat() {

    const liste = alleEreignisse();
    const ersterDesMonats = new Date(anker.getFullYear(), anker.getMonth(), 1);
    const letzterDesMonats = new Date(anker.getFullYear(), anker.getMonth() + 1, 0);
    const start = montagDerWoche(ersterDesMonats);
    const wochen = Math.ceil(
        (tageZwischen(datumZuId(start), datumZuId(letzterDesMonats)) + 1) / 7
    );

    const wochenHtml = Array.from({ length: wochen }, (_, w) => {

        const tagIds = Array.from({ length: 7 }, (_, i) => datumZuId(tagePlus(start, w * 7 + i)));

        const zellen = tagIds.map(id => {

            const fremd = idZuDatum(id).getMonth() !== anker.getMonth();

            return `<div class="kal-monat-zelle ${fremd ? "ausserhalb" : ""} ${istWochenende(id) ? "wochenende" : ""} ${id === gewaehlterTag ? "gewaehlt" : ""}" data-datum="${id}" data-zelle="1"></div>`;

        }).join("");

        const zahlen = tagIds.map(id => {

            const d = idZuDatum(id);
            const fremd = d.getMonth() !== anker.getMonth();

            return `
                <div class="kal-monat-zahl ${fremd ? "ausserhalb" : ""} ${istHeute(id) ? "heute" : ""}">
                    <span>${d.getDate()}</span>
                </div>
            `;

        }).join("");

        return `
            <div class="kal-monat-woche">
                <div class="kal-monat-hintergrund">${zellen}</div>
                <div class="kal-monat-zahlen">${zahlen}</div>
                <div class="kal-monat-balken" data-woche="${w}"></div>
            </div>
        `;

    }).join("");

    buehneEl.innerHTML = `
        <div class="kal-monat">
            <div class="kal-monat-kopf">${WOCHENTAGE_KURZ.map(t => `<div>${t}</div>`).join("")}</div>
            <div class="kal-monat-raster">${wochenHtml}</div>
            ${istHandy() ? renderTagesliste(liste) : ""}
        </div>
    `;

    monatsZustand = { start, wochen };
    monatsBalkenFuellen(liste, start, wochen);

}

// Wie viele Balkenzeilen pro Woche Platz haben, hängt von der Fensterhöhe
// ab – deshalb erst das Raster aufbauen, dann messen, dann füllen.
function monatsBalkenFuellen(liste, start, wochen) {

    const kaesten = [...buehneEl.querySelectorAll(".kal-monat-balken")];

    if (kaesten.length === 0) {
        return;
    }

    const stil = getComputedStyle(kaesten[0]);
    const zeilenHoehe = parseFloat(stil.gridAutoRows) || 18;
    const luecke = parseFloat(stil.rowGap) || 2;
    const platz = kaesten[0].clientHeight;
    const maxZeilen = Math.max(1, Math.floor((platz + luecke) / (zeilenHoehe + luecke)));

    kaesten.forEach((kasten, w) => {

        const wochenStartId = datumZuId(tagePlus(start, w * 7));
        const wochenEndeId = datumZuId(tagePlus(start, w * 7 + 6));

        const eintraege = liste
            .filter(e => tageZwischen(e.vonId, wochenEndeId) >= 0 && tageZwischen(wochenStartId, e.bisId) >= 0)
            .map(e => ({
                e,
                vonIdx: Math.max(0, tageZwischen(wochenStartId, e.vonId)),
                bisIdx: Math.min(6, tageZwischen(wochenStartId, e.bisId))
            }));

        const platziert = zeilenZuweisen(eintraege);
        const benoetigt = Math.max(0, ...platziert.map(b => b.zeile + 1));

        // Passt nicht alles: letzte Zeile für "+n" reservieren (auf dem
        // Handy blendet das CSS diesen Hinweis aus, dort zählt jede Zeile).
        const zeigeMehr = benoetigt > maxZeilen && !istHandy();
        const sichtbareZeilen = zeigeMehr ? maxZeilen - 1 : maxZeilen;

        const balkenHtml = platziert
            .filter(b => b.zeile < sichtbareZeilen)
            .map(b => monatsEintragHtml(b, wochenStartId))
            .join("");

        const versteckt = {};

        platziert.filter(b => b.zeile >= sichtbareZeilen).forEach(b => {
            for (let i = b.vonIdx; i <= b.bisIdx; i += 1) {
                versteckt[i] = (versteckt[i] || 0) + 1;
            }
        });

        const mehrHtml = zeigeMehr
            ? Object.entries(versteckt).map(([spalte, anzahl]) =>
                `<div class="kal-monat-mehr" style="grid-column:${Number(spalte) + 1};grid-row:${maxZeilen}">+${anzahl}</div>`
            ).join("")
            : "";

        kasten.innerHTML = balkenHtml + mehrHtml;

    });

}

// Griffe zum Verlängern/Verkürzen eines ganztägigen Balkens. Ein Balken,
// der am Rand der Woche abgeschnitten ist, bekommt dort keinen Griff -
// er gehörte zu einem Datum, das hier gar nicht sichtbar ist.
function balkenGriffeHtml(b, fensterVonId) {

    const beginntHier = idPlus(fensterVonId, b.vonIdx) === b.e.vonId;
    const endetHier = idPlus(fensterVonId, b.bisIdx) === b.e.bisId;

    return [
        beginntHier ? `<div class="kal-griff links" data-modus="tage-anfang"></div>` : "",
        endetHier ? `<div class="kal-griff rechts" data-modus="tage-ende"></div>` : ""
    ].join("");

}

function monatsEintragHtml(b, wochenStartId) {

    const stil = `grid-column:${b.vonIdx + 1} / span ${b.bisIdx - b.vonIdx + 1};grid-row:${b.zeile + 1}`;

    if (istBalken(b.e)) {

        return `
            <div class="kal-balken ${ereignisStil(b.e)}" data-id="${escapeHtml(b.e.id)}" data-modus="tage"
                 style="${stil}" title="${escapeHtml(b.e.titel)}">
                <span class="kal-ev-titel">${escapeHtml(b.e.titel)}</span>
                ${balkenGriffeHtml(b, wochenStartId)}
            </div>
        `;

    }

    return `
        <div class="kal-punkt-ereignis ${ereignisStil(b.e)}" data-id="${escapeHtml(b.e.id)}" data-modus="tage"
             style="${stil}" title="${escapeHtml(b.e.titel)}">
            <span class="kal-punkt"></span>
            <span class="kal-ev-zeit">${zeitAusMinuten(b.e.vonMin)}</span>
            <span class="kal-ev-titel">${escapeHtml(b.e.titel)}</span>
        </div>
    `;

}

function renderTagesliste(liste) {

    const d = idZuDatum(gewaehlterTag);
    const eintraege = nachZeitSortiert(ereignisseAmTag(liste, gewaehlterTag));

    const inhalt = eintraege.length
        ? eintraege.map(e => `
            <div class="kal-listeneintrag" data-id="${escapeHtml(e.id)}">
                <span class="kal-le-zeit">${istBalken(e) ? "ganztägig" : zeitAusMinuten(e.vonMin)}</span>
                <span class="kal-muster ${ereignisStil(e)}"></span>
                <span class="kal-le-titel">${escapeHtml(e.titel)}</span>
            </div>
        `).join("")
        : `<p class="kal-leer">Keine Einträge</p>`;

    return `
        <div class="kal-tagesliste">
            <h3>${WOCHENTAGE_LANG[(d.getDay() + 6) % 7]}, ${d.getDate()}. ${MONATE[d.getMonth()]}</h3>
            ${inhalt}
        </div>
    `;

}

// ============================================================
// Navigation
// ============================================================

function ansichtSetzen(neu) {

    if (ansicht === "monat" && neu !== "monat") {
        anker = idZuDatum(gewaehlterTag);
    }

    ansicht = neu;
    localStorage.setItem("kalenderAnsicht", neu);
    render();

}

function blaettern(richtung) {

    if (ansicht === "tag") {

        anker = tagePlus(anker, richtung);
        gewaehlterTag = datumZuId(anker);

    } else if (ansicht === "woche") {

        anker = tagePlus(anker, 7 * richtung);
        gewaehlterTag = datumZuId(anker);

    } else {

        anker = new Date(anker.getFullYear(), anker.getMonth() + richtung, 1);
        anker.setHours(0, 0, 0, 0);

        const heutigerMonat =
            heute.getFullYear() === anker.getFullYear() && heute.getMonth() === anker.getMonth();

        gewaehlterTag = datumZuId(heutigerMonat ? heute : anker);

    }

    render();

}

function heuteAnzeigen() {

    anker = new Date(heute);
    gewaehlterTag = datumZuId(heute);
    render();

}

function aufTaste(e) {

    const imFeld = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);

    if (e.key === "Escape") {
        schliesseEditor();
        hilfeSchliessen();
        auswahlSetzen(null);
        return;
    }

    if (imFeld || e.metaKey || e.ctrlKey || e.altKey) {
        return;
    }

    const editorOffen = !document.getElementById("ereignisOverlay").classList.contains("hidden");

    if (editorOffen) {
        return;
    }

    // "Entfernen" heisst auf Schweizer Tastaturen Backspace, auf anderen
    // Delete - beide sollen das ausgewählte Ereignis löschen.
    if ((e.key === "Backspace" || e.key === "Delete") && ausgewaehltesEreignis) {
        e.preventDefault();
        ausgewaehltesLoeschen();
        return;
    }

    const aktionen = {
        ArrowLeft: () => blaettern(-1),
        ArrowRight: () => blaettern(1),
        t: heuteAnzeigen,
        T: heuteAnzeigen,
        1: () => ansichtSetzen("tag"),
        2: () => ansichtSetzen("woche"),
        3: () => ansichtSetzen("monat"),
        n: () => neuesEreignis(),
        N: () => neuesEreignis()
    };

    if (aktionen[e.key]) {
        e.preventDefault();
        aktionen[e.key]();
    }

}

// ============================================================
// Zeigerbedienung: antippen, ziehen, wischen
// ============================================================

// Während ein Balken gezogen wird, zeigt die Ansicht ihn schon mit den
// Zieldaten - alleEreignisse() tauscht sie für genau dieses Ereignis ein.
let zugVorschau = null;    // { id, vonId, bisId }
let zeitrasterTage = [];   // zuletzt gezeichnete Tage in Tag/Woche
let monatsZustand = null;  // { start, wochen } der Monatsansicht

let zug = null;        // bestehendes Ereignis verschieben / Dauer ändern
let neuZug = null;     // neues Ereignis durch Aufziehen einer Fläche
let klickSperre = false;
let wisch = null;

function interaktionVerdrahten() {

    buehneEl.addEventListener("click", aufKlick);
    buehneEl.addEventListener("dblclick", aufDoppelklick);
    buehneEl.addEventListener("pointerdown", aufZeigerAbwaerts);

    window.addEventListener("pointermove", aufZeigerBewegung);
    window.addEventListener("pointerup", aufZeigerAufwaerts);
    window.addEventListener("pointercancel", zugVerwerfen);

    // Sobald wirklich gezogen wird, darf der Browser nicht mehr scrollen.
    // Das geht nur mit einem nicht-passiven Listener (deshalb hier und
    // nicht per touch-action im CSS – sonst liesse sich die Ansicht nicht
    // mehr scrollen, wenn der Finger auf einem Ereignis aufsetzt).
    window.addEventListener("touchmove", e => {
        if ((zug && zug.aktiv) || (neuZug && neuZug.aktiv)) {
            e.preventDefault();
        }
    }, { passive: false });

    buehneEl.addEventListener("touchstart", wischStart, { passive: true });
    buehneEl.addEventListener("touchend", wischEnde, { passive: true });

}

function auswahlSetzen(id) {

    if (ausgewaehltesEreignis === id) {
        return;
    }

    ausgewaehltesEreignis = id;
    auswahlAnzeigen();

}

// Die Auswahl überlebt jedes Neuzeichnen: render() baut die Bühne per
// innerHTML neu auf, die Klasse muss danach wieder gesetzt werden.
function auswahlAnzeigen() {

    buehneEl.querySelectorAll(".ausgewaehlt").forEach(el => el.classList.remove("ausgewaehlt"));
    document.getElementById("kalWegKnopf")?.remove();

    if (!ausgewaehltesEreignis) {
        return;
    }

    const teile = [...buehneEl.querySelectorAll(`[data-id="${CSS.escape(ausgewaehltesEreignis)}"]`)];

    teile.forEach(el => el.classList.add("ausgewaehlt"));

    // Auf dem Handy gibt es keine Entfernen-Taste - dort bekommt das
    // ausgewählte Ereignis ein kleines ✕.
    if (teile.length > 0 && window.matchMedia("(hover: none)").matches) {

        const knopf = document.createElement("button");

        knopf.id = "kalWegKnopf";
        knopf.className = "kal-weg";
        knopf.type = "button";
        knopf.textContent = "✕";
        knopf.title = "Ereignis löschen";
        knopf.addEventListener("click", e => {
            e.stopPropagation();
            ausgewaehltesLoeschen();
        });

        teile[teile.length - 1].appendChild(knopf);

    }

}

function ausgewaehltesLoeschen() {

    const e = findeEreignis(ausgewaehltesEreignis);

    if (!e || !confirm(`"${e.titel}" wirklich löschen?`)) {
        return;
    }

    ereignisSammlung.loeschen(e.id);
    auswahlSetzen(null);

}

function findeEreignis(id) {
    return alleEreignisse().find(e => String(e.id) === String(id)) || null;
}

function datumUnterZeiger(e) {

    const el = document.elementFromPoint(e.clientX, e.clientY);

    return el?.closest("[data-datum]")?.dataset.datum || null;

}

function aufKlick(e) {

    if (klickSperre) {
        klickSperre = false;
        return;
    }

    const eintrag = e.target.closest("[data-id]");

    if (eintrag) {

        // Erster Klick wählt nur aus (Griffe erscheinen, Entfernen-Taste
        // löscht), der zweite öffnet den Editor - damit ein Fehlklick
        // nicht gleich einen Dialog aufreisst.
        if (ausgewaehltesEreignis === eintrag.dataset.id) {
            ereignisOeffnen(eintrag.dataset.id);
        } else {
            auswahlSetzen(eintrag.dataset.id);
        }

        return;

    }

    auswahlSetzen(null);

    const wochenleisteTag = e.target.closest("[data-wltag]");

    if (wochenleisteTag) {
        zuDatumSpringen(wochenleisteTag.dataset.wltag);
        return;
    }

    const tagkopf = e.target.closest("[data-tagkopf]");

    if (tagkopf) {
        anker = idZuDatum(tagkopf.dataset.datum);
        gewaehlterTag = tagkopf.dataset.datum;
        ansichtSetzen("tag");
        return;
    }

    const zelle = e.target.closest("[data-zelle]");

    if (zelle) {
        gewaehlterTag = zelle.dataset.datum;
        render();
        return;
    }

    const ganztagsFlaeche = e.target.closest(".kal-ganztags-fuell");

    if (ganztagsFlaeche) {
        neuesEreignis({ tagId: ganztagsFlaeche.dataset.datum, ganztags: true });
        return;
    }

    const spalte = e.target.closest("[data-spalte]");

    if (spalte) {

        const rechteck = spalte.getBoundingClientRect();
        const anteil = (e.clientY - rechteck.top) / rechteck.height;
        const minuten = Math.floor((anteil * 1440) / RASTER_MINUTEN) * RASTER_MINUTEN;

        neuesEreignis({
            tagId: spalte.dataset.datum,
            vonMin: Math.max(0, Math.min(1440 - 60, minuten))
        });

    }

}

function aufDoppelklick(e) {

    const eintrag = e.target.closest("[data-id]");

    if (eintrag) {
        ereignisOeffnen(eintrag.dataset.id);
        return;
    }

    const zelle = e.target.closest("[data-zelle]");

    if (zelle) {
        neuesEreignis({ tagId: zelle.dataset.datum, ganztags: true });
    }

}

function aufZeigerAbwaerts(e) {

    if (e.button > 0) {
        return;
    }

    const el = e.target.closest("[data-id][data-modus]");

    if (!el) {
        // Nichts getroffen: auf freier Fläche beginnt das Aufziehen eines
        // neuen Ereignisses (wie in Apple-/Google-Kalender).
        neuZugStarten(e);
        return;
    }

    const ereignis = findeEreignis(el.dataset.id);

    if (!ereignis) {
        return;
    }

    zug = {
        el,
        ereignis,
        modus: (e.target.closest(".kal-griff") || el).dataset.modus,
        zeigerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startDatum: datumUnterZeiger(e) || ereignis.vonId,
        letztesDatum: null,
        stilVorher: el.getAttribute("style"),
        dauer: ereignis.bisMin - ereignis.vonMin,
        aktiv: false,
        verschoben: false,
        ziel: null,
        timer: null
    };

    // Auf dem Handy erst nach kurzem Halten ziehen, damit normales
    // Scrollen und Wischen weiter funktionieren. Ausnahme: der Griff
    // eines bereits ausgewählten Ereignisses - der ist nur dann sichtbar,
    // wer ihn anfasst, will ziehen.
    const amGriffDesAusgewaehlten =
        e.target.closest(".kal-griff") && ausgewaehltesEreignis === ereignis.id;

    if (e.pointerType === "touch" && !amGriffDesAusgewaehlten) {
        zug.timer = setTimeout(zugAktivieren, 350);
    } else if (e.pointerType === "touch") {
        zugAktivieren();
    }

}

function zugAktivieren() {

    if (!zug || zug.aktiv) {
        return;
    }

    zug.aktiv = true;
    zug.el.classList.add("zieht");
    zug.el.style.pointerEvents = "none";

    // Beim Ziehen über das Raster darf kein anderer Balken die Suche nach
    // dem Datum unter dem Zeiger verdecken (siehe datumUnterZeiger).
    if (zug.modus === "tage" || zug.modus === "tage-anfang" || zug.modus === "tage-ende") {
        buehneEl.classList.add("zieht-neu");
    }

    navigator.vibrate?.(8);

}

function aufZeigerBewegung(e) {

    if (neuZug && e.pointerId === neuZug.zeigerId) {
        neuZugBewegen(e);
        return;
    }

    if (!zug || e.pointerId !== zug.zeigerId) {
        return;
    }

    const dx = e.clientX - zug.startX;
    const dy = e.clientY - zug.startY;
    const strecke = Math.hypot(dx, dy);

    if (!zug.aktiv) {

        if (zug.timer) {

            // Finger bewegt sich vor Ablauf des Haltens: das war Scrollen
            // oder Wischen, kein Ziehen.
            if (strecke > 8) {
                clearTimeout(zug.timer);
                zug = null;
            }

            return;

        }

        if (strecke < 4) {
            return;
        }

        zugAktivieren();

    }

    zug.verschoben = true;
    zugZielBerechnen(e, dx, dy);

}

function pixelProMinute() {

    const spalte = buehneEl.querySelector(".kal-tagspalte");

    return spalte ? spalte.offsetHeight / 1440 : 0.5;

}

function zugZielBerechnen(e, dx, dy) {

    const alt = zug.ereignis;
    const raster = m => Math.round(m / RASTER_MINUTEN) * RASTER_MINUTEN;

    if (zug.modus === "groesse-ende") {

        const bisMin = Math.max(
            alt.vonMin + RASTER_MINUTEN,
            Math.min(1440, raster(alt.bisMin + dy / pixelProMinute()))
        );

        zug.ziel = { vonId: alt.vonId, bisId: alt.bisId, vonMin: alt.vonMin, bisMin };
        zug.el.style.height = ((bisMin - alt.vonMin) / 1440) * 100 + "%";

        return;

    }

    if (zug.modus === "groesse-anfang") {

        const vonMin = Math.min(
            alt.bisMin - RASTER_MINUTEN,
            Math.max(0, raster(alt.vonMin + dy / pixelProMinute()))
        );

        zug.ziel = { vonId: alt.vonId, bisId: alt.bisId, vonMin, bisMin: alt.bisMin };
        zug.el.style.top = (vonMin / 1440) * 100 + "%";
        zug.el.style.height = ((alt.bisMin - vonMin) / 1440) * 100 + "%";

        return;

    }

    // Ganztägigen Balken am Anfang oder am Ende verlängern/verkürzen.
    // Statt den Balken selbst zu verschieben, werden die betroffenen Tage
    // hervorgehoben - im Monatsraster kann sich ein Balken sonst über
    // mehrere Wochenzeilen erstrecken und liesse sich gar nicht sinnvoll
    // mitziehen.
    if (zug.modus === "tage-anfang" || zug.modus === "tage-ende") {

        // Findet sich unter dem Zeiger kein Datum (z.B. ausserhalb des
        // Rasters), bleibt das Ziel wie es war - ein Rückfall auf den
        // Ereignisanfang hätte den Balken sonst auf einen Tag verkürzt.
        const datum = datumUnterZeiger(e) || zug.letztesDatum;

        if (!datum) {
            return;
        }

        zug.letztesDatum = datum;

        const ziel = zug.modus === "tage-anfang"
            ? { vonId: tageZwischen(datum, alt.bisId) >= 0 ? datum : alt.bisId, bisId: alt.bisId }
            : { vonId: alt.vonId, bisId: tageZwischen(alt.vonId, datum) >= 0 ? datum : alt.vonId };

        zug.ziel = { ...ziel, vonMin: alt.vonMin, bisMin: alt.bisMin };
        zugVorschau = { id: alt.id, vonId: ziel.vonId, bisId: ziel.bisId };
        balkenNeuZeichnen();

        return;

    }

    const zielDatum = datumUnterZeiger(e);
    const tageDelta = zielDatum ? tageZwischen(zug.startDatum, zielDatum) : 0;

    const ziel = {
        vonId: idPlus(alt.vonId, tageDelta),
        bisId: idPlus(alt.bisId, tageDelta),
        vonMin: alt.vonMin,
        bisMin: alt.bisMin
    };

    if (zug.modus === "zeit") {

        ziel.vonMin = Math.max(0, Math.min(1440 - zug.dauer, raster(alt.vonMin + dy / pixelProMinute())));
        ziel.bisMin = ziel.vonMin + zug.dauer;

        const spaltenBreite = buehneEl.querySelector(".kal-tagspalte")?.offsetWidth || 0;

        zug.el.style.transform =
            `translate(${tageDelta * spaltenBreite}px, ${(ziel.vonMin - alt.vonMin) * pixelProMinute()}px)`;

    } else {

        // Ganztägiger Balken verschieben: nicht den Knoten mitschleppen,
        // sondern den Balken an der Zielstelle zeichnen - im Monatsraster
        // kann er sich dabei über mehrere Wochenzeilen erstrecken.
        zugVorschau = { id: alt.id, vonId: ziel.vonId, bisId: ziel.bisId };
        zug.ziel = ziel;
        balkenNeuZeichnen();

        return;

    }

    zug.ziel = ziel;

}

function aufZeigerAufwaerts(e) {

    if (neuZug && e.pointerId === neuZug.zeigerId) {
        neuZugBeenden();
        return;
    }

    if (!zug || e.pointerId !== zug.zeigerId) {
        return;
    }

    const beendet = zug;
    zug = null;

    clearTimeout(beendet.timer);
    zugAufraeumen(beendet);

    const hatteVorschau = zugVorschau !== null;
    zugVorschau = null;

    if (!beendet.aktiv || !beendet.verschoben || !beendet.ziel) {

        if (hatteVorschau) {
            render();
        }

        return;

    }

    // Nach einem Ziehen darf der folgende Klick nicht noch den Editor öffnen.
    klickSperre = true;
    setTimeout(() => { klickSperre = false; }, 400);

    const alt = beendet.ereignis;
    const ziel = beendet.ziel;

    if (
        ziel.vonId === alt.vonId && ziel.bisId === alt.bisId &&
        ziel.vonMin === alt.vonMin && ziel.bisMin === alt.bisMin
    ) {
        render();
        return;
    }

    ereignisVerschieben(alt, ziel);

}

function zugVerwerfen() {

    if (neuZug) {
        neuZugAufraeumen(neuZug);
        neuZug = null;
    }

    zugVorschau = null;

    if (!zug) {
        return;
    }

    clearTimeout(zug.timer);
    zugAufraeumen(zug);
    zug = null;
    render();

}

function zugAufraeumen(z) {

    // Den Stil so wiederherstellen, wie er gerendert wurde. Einzelne
    // Eigenschaften zu leeren ginge schief: top und height stammen bei
    // einem Termin aus dem Rendering, nicht vom Ziehen - ohne sie fiele
    // die Höhe auf null und das Ereignis wäre unsichtbar, bis das
    // nächste Mal neu gezeichnet wird.
    z.el.setAttribute("style", z.stilVorher || "");
    z.el.classList.remove("zieht");

    buehneEl.classList.remove("zieht-neu");
    buehneEl.querySelectorAll(".auswahl").forEach(el => el.classList.remove("auswahl"));

}

// --- Neues Ereignis durch Aufziehen ---
//
// Auf freier Fläche gezogen = Zeitraum festlegen, loslassen öffnet den
// Editor mit genau diesem Zeitraum. In Tag/Woche entsteht dabei ein
// Termin mit Uhrzeit (der Tag bleibt der, in dem die Geste begann), in
// der Monats- und in der Ganztags-Zeile ein ganztägiges Ereignis über
// die überstrichenen Tage.

function minutenAnPosition(spalte, clientY) {

    const rechteck = spalte.getBoundingClientRect();
    const anteil = (clientY - rechteck.top) / rechteck.height;

    return Math.max(0, Math.min(
        1440 - RASTER_MINUTEN,
        Math.floor((anteil * 1440) / RASTER_MINUTEN) * RASTER_MINUTEN
    ));

}

function neuZugStarten(e) {

    const spalte = e.target.closest("[data-spalte]");
    const flaeche = spalte
        || e.target.closest(".kal-ganztags-fuell")
        || e.target.closest("[data-zelle]");

    if (!flaeche || !flaeche.dataset.datum) {
        return;
    }

    neuZug = {
        art: spalte ? "zeit" : "tage",
        flaeche,
        zeigerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startDatum: flaeche.dataset.datum,
        startMin: spalte ? minutenAnPosition(spalte, e.clientY) : 0,
        letztesDatum: flaeche.dataset.datum,
        aktiv: false,
        gezogen: false,
        bereich: null,
        vorschau: null,
        timer: null
    };

    // Auf dem Handy erst nach kurzem Halten, sonst liesse sich die
    // Ansicht nicht mehr scrollen und nicht mehr wischen.
    if (e.pointerType === "touch") {
        neuZug.timer = setTimeout(neuZugAktivieren, 350);
    }

}

function neuZugAktivieren() {

    if (!neuZug || neuZug.aktiv) {
        return;
    }

    neuZug.aktiv = true;
    buehneEl.classList.add("zieht-neu");
    navigator.vibrate?.(8);
    neuZugBereichSetzen(neuZug.startDatum, neuZug.startMin);

}

function neuZugBewegen(e) {

    const strecke = Math.hypot(e.clientX - neuZug.startX, e.clientY - neuZug.startY);

    if (!neuZug.aktiv) {

        if (neuZug.timer) {

            // Finger bewegt sich vor Ablauf des Haltens: das war Scrollen
            // oder Wischen, kein Aufziehen.
            if (strecke > 8) {
                clearTimeout(neuZug.timer);
                neuZug = null;
            }

            return;

        }

        if (strecke < 5) {
            return;
        }

        neuZugAktivieren();

    }

    neuZug.gezogen = true;

    if (neuZug.art === "zeit") {

        neuZugBereichSetzen(neuZug.startDatum, minutenAnPosition(neuZug.flaeche, e.clientY));

    } else {

        // Über einem bestehenden Balken findet elementFromPoint kein
        // Datum - dann beim zuletzt bekannten bleiben.
        neuZug.letztesDatum = datumUnterZeiger(e) || neuZug.letztesDatum;
        neuZugBereichSetzen(neuZug.letztesDatum, 0);

    }

}

function neuZugBereichSetzen(datum, minuten) {

    if (neuZug.art === "zeit") {

        neuZug.bereich = {
            vonId: neuZug.startDatum,
            bisId: neuZug.startDatum,
            vonMin: Math.min(neuZug.startMin, minuten),
            bisMin: Math.min(1440, Math.max(neuZug.startMin, minuten) + RASTER_MINUTEN)
        };

        neuVorschauZeichnen();

        return;

    }

    const frueher = neuZug.startDatum <= datum;

    neuZug.bereich = {
        vonId: frueher ? neuZug.startDatum : datum,
        bisId: frueher ? datum : neuZug.startDatum,
        vonMin: 0,
        bisMin: 1440
    };

    neuAuswahlZeichnen();

}

function neuVorschauZeichnen() {

    const { vonMin, bisMin } = neuZug.bereich;

    if (!neuZug.vorschau) {
        neuZug.vorschau = document.createElement("div");
        neuZug.vorschau.className = "kal-ereignis vorschau";
        neuZug.flaeche.appendChild(neuZug.vorschau);
    }

    neuZug.vorschau.style.top = (vonMin / 1440) * 100 + "%";
    neuZug.vorschau.style.height = ((bisMin - vonMin) / 1440) * 100 + "%";
    neuZug.vorschau.textContent = `${zeitAusMinuten(vonMin)} – ${zeitAusMinuten(bisMin)}`;

}

function neuAuswahlZeichnen() {
    tageHervorheben(neuZug.bereich.vonId, neuZug.bereich.bisId);
}

// Hebt die Tage von..bis in der Monats- und in der Ganztags-Zeile hervor.
// Wird beim Aufziehen eines neuen Ereignisses und beim Ziehen an den
// Enden eines ganztägigen Balkens benutzt.
function tageHervorheben(vonId, bisId) {

    buehneEl.querySelectorAll(".auswahl").forEach(el => el.classList.remove("auswahl"));

    buehneEl
        .querySelectorAll(".kal-monat-zelle[data-datum], .kal-ganztags-fuell[data-datum]")
        .forEach(el => {
            if (el.dataset.datum >= vonId && el.dataset.datum <= bisId) {
                el.classList.add("auswahl");
            }
        });

}

function neuZugAufraeumen(z) {

    z?.vorschau?.remove();
    buehneEl.classList.remove("zieht-neu");
    buehneEl.querySelectorAll(".auswahl").forEach(el => el.classList.remove("auswahl"));

}

function neuZugBeenden() {

    const beendet = neuZug;
    neuZug = null;

    clearTimeout(beendet.timer);
    neuZugAufraeumen(beendet);

    // Nur getippt statt gezogen: darum kümmert sich aufKlick().
    if (!beendet.aktiv || !beendet.gezogen || !beendet.bereich) {
        return;
    }

    klickSperre = true;
    setTimeout(() => { klickSperre = false; }, 400);

    const bereich = beendet.bereich;

    neuesEreignis(beendet.art === "zeit"
        ? { tagId: bereich.vonId, vonMin: bereich.vonMin, bisMin: bereich.bisMin, ganztags: false }
        : { tagId: bereich.vonId, bisTagId: bereich.bisId, ganztags: true });

}

// --- Wischen auf dem Handy ---

function wischStart(e) {

    if (e.touches.length !== 1) {
        wisch = null;
        return;
    }

    wisch = { x: e.touches[0].clientX, y: e.touches[0].clientY, zeit: Date.now() };

}

function wischEnde(e) {

    if (!wisch || zug?.aktiv || neuZug?.aktiv) {
        wisch = null;
        return;
    }

    const letzter = e.changedTouches[0];
    const dx = letzter.clientX - wisch.x;
    const dy = letzter.clientY - wisch.y;
    const dauer = Date.now() - wisch.zeit;

    wisch = null;

    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.8 && dauer < 700) {
        blaettern(dx < 0 ? 1 : -1);
    }

}

// ============================================================
// Editor
// ============================================================

let editorZustand = null;

function editorFelder() {

    return {
        overlay: document.getElementById("ereignisOverlay"),
        ueberschrift: document.getElementById("ereignisUeberschrift"),
        titel: document.getElementById("ereignisTitel"),
        ganztags: document.getElementById("ereignisGanztags"),
        vonDatum: document.getElementById("ereignisVonDatum"),
        vonZeit: document.getElementById("ereignisVonZeit"),
        bisDatum: document.getElementById("ereignisBisDatum"),
        bisZeit: document.getElementById("ereignisBisZeit"),
        fehler: document.getElementById("ereignisFehler"),
        typ: document.getElementById("ereignisTyp"),
        personen: document.getElementById("ereignisPersonen"),
        notiz: document.getElementById("ereignisNotiz"),
        loeschen: document.getElementById("ereignisLoeschen")
    };

}

function editorVerdrahten() {

    const f = editorFelder();

    document.getElementById("ereignisAbbrechen").addEventListener("click", schliesseEditor);
    document.getElementById("ereignisSpeichern").addEventListener("click", editorSpeichern);
    f.loeschen.addEventListener("click", editorLoeschen);

    f.overlay.addEventListener("click", e => {
        if (e.target === f.overlay) {
            schliesseEditor();
        }
    });

    f.ganztags.addEventListener("change", zeitfelderAktualisieren);

    f.titel.addEventListener("input", () => {
        // Ohne eigene Wahl richtet sich die Art nach den Namen im Titel -
        // beides muss beim Tippen mitlaufen.
        personenBereichAktualisieren();
        typreiheAktualisieren();
    });

    f.titel.addEventListener("keydown", e => {
        if (e.key === "Enter") {
            e.preventDefault();
            editorSpeichern();
        }
    });

    // Enddatum zieht mit, wenn der Beginn nach hinten geschoben wird.
    f.vonDatum.addEventListener("change", () => {
        if (f.vonDatum.value && tageZwischen(f.vonDatum.value, f.bisDatum.value) < 0) {
            f.bisDatum.value = f.vonDatum.value;
        }
    });

    f.typ.addEventListener("click", e => {

        const knopf = e.target.closest("button[data-typ]");

        if (!knopf) {
            return;
        }

        editorZustand.typ = knopf.dataset.typ;
        typreiheAktualisieren();

    });

    f.personen.addEventListener("click", aufPersonenKlick);

}

function zeitfelderAktualisieren() {

    const f = editorFelder();
    const ganztags = f.ganztags.checked;

    f.vonZeit.classList.toggle("hidden", ganztags);
    f.bisZeit.classList.toggle("hidden", ganztags);

}

// Die Art, die gerade gilt: entweder ausdrücklich gewählt oder aus dem
// Titel abgeleitet (Namen erkannt = Aufenthalt).
function aktuellerTyp() {

    if (editorZustand?.typ) {
        return editorZustand.typ;
    }

    const titel = editorFelder().titel.value;

    return namenAusText(titel, erkennungsNamen()).length > 0 ? PERSONEN_TYP : STANDARD_TYP;

}

function typreiheAktualisieren() {

    const aktiv = aktuellerTyp();

    editorFelder().typ.querySelectorAll("button[data-typ]").forEach(knopf => {
        knopf.classList.toggle("aktiv", knopf.dataset.typ === aktiv);
    });

}

// Bekannte Namen als Chips: antippen schreibt den Namen in den Titel
// oder nimmt ihn wieder heraus. Der Titel bleibt die einzige Quelle -
// erkannt wird weiterhin genau so wie bisher (shared/namen.js).
function personenBereichAktualisieren() {

    const f = editorFelder();

    if (!editorZustand) {
        return;
    }

    const namen = erkennungsNamen();
    const titel = f.titel.value;
    const erkannt = namenAusText(titel, namen);
    const kandidaten = namensKandidaten(titel, namen).slice(0, 8);

    // Namen, die im Titel stehen, aber (noch) nicht in der Liste sind,
    // trotzdem zeigen - sonst verschwänden sie aus der Reihe.
    const alleNamen = [...new Set([...namen, ...erkannt])];

    const chips = alleNamen.map(n => `
        <button type="button" class="chip ${erkannt.includes(n) ? "aktiv" : ""}"
                data-name="${escapeHtml(n)}"
                title="${erkannt.includes(n) ? "Aus dem Titel nehmen" : "In den Titel schreiben"}">${escapeHtml(n)}</button>
    `).join("");

    const neuHtml = kandidaten.length
        ? `<div class="kal-chipreihe">${kandidaten.map(k =>
            `<button type="button" class="chip kal-chip-neu" data-neu="${escapeHtml(k.name)}" title="Als Person merken">+ ${escapeHtml(k.name)}</button>`
        ).join("")}</div>`
        : "";

    f.personen.innerHTML = `
        <div class="kal-personen-kopf">
            <span class="rubrik">Personen</span>
            <a class="text-link" href="../menuplan/">Menüplan</a>
        </div>
        ${alleNamen.length
            ? `<div class="kal-chipreihe">${chips}</div>`
            : `<p class="hinweis-text">Noch keine Namen bekannt – einfach in den Titel schreiben.</p>`}
        ${neuHtml ? `<p class="hinweis-text">Neu – ist das eine Person?</p>${neuHtml}` : ""}
    `;

}

// --- Namen im Titel an- und abwählen ---

function nameImTitelUmschalten(name) {

    const f = editorFelder();
    const erkannt = namenAusText(f.titel.value, erkennungsNamen());

    f.titel.value = erkannt.includes(name)
        ? nameAusTitelEntfernen(f.titel.value, name)
        : nameAnTitelHaengen(f.titel.value, name);

    personenBereichAktualisieren();
    typreiheAktualisieren();

}

function nameAnTitelHaengen(titel, name) {

    const vorhanden = String(titel).trim();

    return vorhanden ? `${vorhanden} & ${name}` : name;

}

// Entfernt die Wortfolge des Namens aus dem Titel - auch in der
// Genitivform ("Annas Zimmer") und unabhängig von Umlauten/Grossschreibung.
function nameAusTitelEntfernen(titel, name) {

    const teile = tokenisieren(name).map(stueck => stueck.norm);

    if (teile.length === 0) {
        return titel;
    }

    const woerter = [...String(titel).matchAll(/\p{L}+/gu)];
    const norm = woerter.map(w => normalisieren(w[0]));

    for (let i = 0; i + teile.length <= woerter.length; i += 1) {

        const passt = teile.every((teil, k) =>
            norm[i + k] === teil ||
            (k === teile.length - 1 && norm[i + k] === teil + "s"));

        if (!passt) {
            continue;
        }

        const letztes = woerter[i + teile.length - 1];

        return titelAufraeumen(
            titel.slice(0, woerter[i].index) +
            titel.slice(letztes.index + letztes[0].length)
        );

    }

    return titel;

}

// Nach dem Herausnehmen bleiben "&", "," oder ein "mit" allein stehen.
function titelAufraeumen(text) {

    return String(text)
        .replace(/\s+/g, " ")
        .replace(/\s+(und|mit)\s*(?=[,&+]|$)/i, "")
        .replace(/\s*([,&+])\s*(?=[,&+])/g, "")
        .replace(/^\s*[,&+]\s*/, "")
        .replace(/\s*[,&+]\s*$/, "")
        .replace(/\s+,/g, ",")
        .trim();

}

async function aufPersonenKlick(e) {

    const name = e.target.closest("[data-name]");
    const neu = e.target.closest("[data-neu]");
    const weg = e.target.closest("[data-weg]");

    if (name) {
        nameImTitelUmschalten(name.dataset.name);
        return;
    }

    try {

        if (neu) {
            namenHinzufuegen(neu.dataset.neu);
        } else if (weg && confirm(`"${weg.dataset.weg}" nicht mehr als Person behandeln?`)) {
            namenEntfernen(weg.dataset.weg);
        }

    } catch (fehler) {

        fehlerMelden("Namensliste konnte nicht gespeichert werden", fehler);

    }

}

function neuesEreignis(vorgabe = {}) {

    const tagId = vorgabe.tagId || gewaehlterTag || datumZuId(anker);
    const ganztags = vorgabe.ganztags ?? (ansicht === "monat");
    const vonMin = vorgabe.vonMin ?? standardStartzeit(tagId);

    editorOeffnen({
        id: null,
        titel: "",
        notiz: "",
        vonId: tagId,
        bisId: vorgabe.bisTagId || tagId,
        ganztags,
        vonMin,
        bisMin: vorgabe.bisMin ?? Math.min(1440, vonMin + 60),
        typ: null
    });

}

function standardStartzeit(tagId) {

    if (!istHeute(tagId)) {
        return 9 * 60;
    }

    const jetzt = new Date();

    return Math.max(0, Math.min(23 * 60, (jetzt.getHours() + 1) * 60));

}

function ereignisOeffnen(id) {

    const e = findeEreignis(id);

    if (e) {
        editorOeffnen(e);
    }

}

function editorOeffnen(e) {

    const f = editorFelder();

    editorZustand = { id: e.id, typ: e.id ? ereignisTyp(e) : null };

    f.ueberschrift.textContent = e.id ? "Ereignis" : "Neues Ereignis";
    f.titel.value = e.id ? e.titel : "";
    f.notiz.value = e.notiz || "";
    f.ganztags.checked = e.ganztags;
    f.vonDatum.value = e.vonId;
    f.bisDatum.value = e.bisId;
    f.vonZeit.value = zeitAusMinuten(e.ganztags ? 9 * 60 : e.vonMin);
    f.bisZeit.value = zeitAusMinuten(e.ganztags ? 10 * 60 : e.bisMin);
    f.loeschen.classList.toggle("hidden", !e.id);
    f.fehler.classList.add("hidden");

    zeitfelderAktualisieren();
    personenBereichAktualisieren();
    typreiheAktualisieren();

    f.overlay.classList.remove("hidden");

    if (!e.id) {
        setTimeout(() => f.titel.focus(), 50);
    }

}

function schliesseEditor() {

    editorZustand = null;
    document.getElementById("ereignisOverlay").classList.add("hidden");

    // Der Fokus darf nicht in einem ausgeblendeten Feld hängen bleiben -
    // sonst landet die Entfernen-Taste dort statt beim ausgewählten
    // Ereignis (und Tastaturbedienung führt ins Leere).
    if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
    }

}

function editorFehler(text) {

    const f = editorFelder();

    f.fehler.textContent = text;
    f.fehler.classList.remove("hidden");

}

async function editorSpeichern() {

    const f = editorFelder();
    const titel = f.titel.value.trim();

    if (!titel) {
        editorFehler("Bitte einen Titel eingeben.");
        return;
    }

    const vonId = f.vonDatum.value;
    const bisId = f.bisDatum.value || vonId;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(vonId) || !/^\d{4}-\d{2}-\d{2}$/.test(bisId)) {
        editorFehler("Bitte Start- und Enddatum wählen.");
        return;
    }

    if (tageZwischen(vonId, bisId) < 0) {
        editorFehler("Das Ende liegt vor dem Beginn.");
        return;
    }

    const ganztags = f.ganztags.checked;
    const vonZeit = f.vonZeit.value || "09:00";
    const bisZeit = f.bisZeit.value || "10:00";

    if (!ganztags && vonId === bisId && minutenAusZeit(bisZeit) <= minutenAusZeit(vonZeit)) {
        editorFehler("Die Endzeit muss nach der Startzeit liegen.");
        return;
    }

    const daten = {
        titel,
        ganztags,
        vonDatum: vonId,
        bisDatum: bisId,
        notiz: f.notiz.value.trim() || undefined,
        typ: aktuellerTyp(),
        vonZeit: ganztags ? undefined : vonZeit,
        bisZeit: ganztags ? undefined : bisZeit
    };

    try {

        const bestehend = editorZustand.id
            ? ereignisseRoh.find(e => e.id === editorZustand.id)
            : null;

        ereignisSammlung.setzen(bestehend
            ? { ...bestehend, ...daten }
            : daten);
        schliesseEditor();

    } catch (fehler) {

        fehlerMelden("Ereignis konnte nicht gespeichert werden", fehler);
        editorFehler("Speichern fehlgeschlagen.");

    }

}

async function editorLoeschen() {

    if (!editorZustand?.id || !confirm("Dieses Ereignis wirklich löschen?")) {
        return;
    }

    try {

        ereignisSammlung.loeschen(editorZustand.id);
        schliesseEditor();

    } catch (fehler) {

        fehlerMelden("Ereignis konnte nicht gelöscht werden", fehler);

    }

}

// Verschieben/Grösse ändern per Ziehen
function ereignisVerschieben(alt, ziel) {

    const bestehend = ereignisseRoh.find(e => e.id === alt.id);

    if (!bestehend) {
        return;
    }

    ereignisSammlung.setzen({
        ...bestehend,
        vonDatum: ziel.vonId,
        bisDatum: ziel.bisId,
        vonZeit: alt.ganztags ? undefined : zeitAusMinuten(ziel.vonMin),
        bisZeit: alt.ganztags ? undefined : zeitAusMinuten(ziel.bisMin)
    });

}

// ============================================================
// Hilfe
// ============================================================

function hilfeOeffnen() {

    const box = document.getElementById("kalNamenVerwaltung");

    box.innerHTML = gelernteNamen.length
        ? `
            <p class="hinweis-text">Bekannte Namen – antippen zum Entfernen:</p>
            <div class="kal-chipreihe">${gelernteNamen.map(n =>
                `<button type="button" class="chip" data-weg="${escapeHtml(n)}">${escapeHtml(n)} ✕</button>`
            ).join("")}</div>
        `
        : `<p class="hinweis-text">Noch keine Namen gelernt.</p>`;

    box.onclick = aufPersonenKlick;

    document.getElementById("hilfeOverlay").classList.remove("hidden");

}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

// Offene Dialoge nach einer Datenänderung nachziehen (z.B. frisch
// gelernter Name -> Chips im Editor und in der Hilfe).
function overlaysAktualisieren() {

    if (editorZustand) {
        personenBereichAktualisieren();
        typreiheAktualisieren();
    }

    if (!document.getElementById("hilfeOverlay").classList.contains("hidden")) {
        hilfeOeffnen();
    }

}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
