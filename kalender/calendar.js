import { db } from "./firebase-config.js";
import {
    collection,
    deleteDoc,
    deleteField,
    doc,
    documentId,
    endAt,
    onSnapshot,
    orderBy,
    query,
    serverTimestamp,
    setDoc,
    startAt,
    writeBatch
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import {
    bekannteNamenAbonnieren,
    namenAusText,
    namenEntfernen,
    namenHinzufuegen,
    namensKandidaten,
    normalisieren
} from "../shared/namen.js";

// ============================================================
// Kalender im Stil der Apple-Kalender-App: Tag / Woche / Monat,
// blättern, Ereignis antippen zum Bearbeiten, ziehen zum Verschieben.
//
// Datenmodell
// - ereignisse/{id}: { titel, vonDatum, bisDatum, ganztags, vonZeit,
//   bisZeit, notiz, farbe, erstelltAm }
//   vonZeit/bisZeit sind "HH:MM" und nur bei ganztags === false gesetzt.
//   Mehrtägige Ereignisse: vonDatum < bisDatum (beide inklusive).
//   Ereignisse mit projektId stammen aus dem Projekte-Modul und werden
//   hier bewusst NICHT mehr angezeigt (siehe Entscheid im Branch).
// - tage/{YYYY-MM-DD}: { personen: string[], aktivitaet: string }
//   "personen" wird nicht mehr von Hand gepflegt, sondern aus den
//   Ereignistiteln abgeleitet (siehe personenSynchronisieren) – damit
//   Menüplan und Einkaufsliste unverändert weiterfunktionieren.
//   "aktivitaet" ist die alte Tagesnotiz; sie wird als ganztägiges
//   Ereignis angezeigt und bleibt bearbeitbar, damit nichts verloren geht.
// ============================================================

const WOCHENTAGE_KURZ = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const WOCHENTAGE_LANG = [
    "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"
];
const MONATE = [
    "Januar", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember"
];

const FARBEN = [
    { id: "blau", wert: "var(--taube)" },
    { id: "rot", wert: "var(--rot)" },
    { id: "gruen", wert: "var(--oliv)" },
    { id: "braun", wert: "var(--braun)" },
    { id: "gold", wert: "var(--gold-dunkel)" },
    { id: "grau", wert: "var(--grau)" }
];

const STANDARD_FARBE = "blau";
const PERSONEN_FARBE = "rot"; // Vorgabe, wenn im Titel Namen erkannt wurden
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
let tageDaten = {};
let gelernteNamen = [];

let ereignisseDa = false;
let tageDa = false;
let namenDa = false;
let migrationGelaufen = false;
let syncTimer = null;

let buehneEl, periodeEl, segmentEl;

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

function zeitKurz(minuten) {

    const m = Math.round(minuten);
    const stunde = Math.floor(m / 60) % 24;
    const rest = m % 60;

    return rest === 0 ? `${stunde}` : `${stunde}:${pad(rest)}`;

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

    ansicht = localStorage.getItem("kalenderAnsicht") || (istHandy() ? "tag" : "woche");

    if (!["tag", "woche", "monat"].includes(ansicht)) {
        ansicht = "woche";
    }

    document.getElementById("kalZurueck").addEventListener("click", () => blaettern(-1));
    document.getElementById("kalVor").addEventListener("click", () => blaettern(1));
    document.getElementById("kalHeute").addEventListener("click", heuteAnzeigen);
    document.getElementById("kalNeu").addEventListener("click", () => neuesEreignis());
    document.getElementById("kalHilfe").addEventListener("click", hilfeOeffnen);
    document.getElementById("kalHilfeZu").addEventListener("click", hilfeSchliessen);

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

    onSnapshot(collection(db, "ereignisse"), snapshot => {

        ereignisseRoh = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        ereignisseDa = true;
        datenGeaendert();

    }, fehler => fehlerMelden("Ereignisse konnten nicht geladen werden", fehler));

    const vonId = datumZuId(tagePlus(heute, -365));
    const bisId = datumZuId(tagePlus(heute, 730));

    onSnapshot(
        query(collection(db, "tage"), orderBy(documentId()), startAt(vonId), endAt(bisId)),
        snapshot => {

            tageDaten = {};
            snapshot.forEach(d => { tageDaten[d.id] = d.data(); });
            tageDa = true;
            datenGeaendert();

        },
        fehler => fehlerMelden("Tagesdaten konnten nicht geladen werden", fehler)
    );

    bekannteNamenAbonnieren(db, namen => {
        gelerntenNamenSetzen(namen);
        namenDa = true;
        datenGeaendert();
    });

}

function gelerntenNamenSetzen(namen) {
    gelernteNamen = [...namen].sort((a, b) => a.localeCompare(b, "de"));
}

// Namen, gegen die erkannt wird: die gelernte Liste plus alles, was in
// den bestehenden Tageseinträgen schon als Person steht (damit die alten
// Daten sofort erkannt werden, noch bevor sie gelernt wurden).
function erkennungsNamen() {

    const ausTagen = new Set();

    Object.values(tageDaten).forEach(tag => {
        (tag.personen || []).forEach(name => {
            if (typeof name === "string" && name.trim()) {
                ausTagen.add(name.trim());
            }
        });
    });

    return [...new Set([...gelernteNamen, ...ausTagen])];

}

function datenGeaendert() {

    render();
    overlaysAktualisieren();

    if (!ereignisseDa || !tageDa || !namenDa) {
        return;
    }

    clearTimeout(syncTimer);
    syncTimer = setTimeout(hintergrundAbgleich, 700);

}

async function hintergrundAbgleich() {

    try {

        if (!migrationGelaufen) {

            migrationGelaufen = true;

            // Wurden alte Personen-Balken zu Ereignissen gemacht, kommt
            // gleich ein neuer Snapshot - dann hier abbrechen, sonst
            // wuerde der Abgleich auf dem alten Stand die eben
            // uebernommenen Tage faelschlich leeren.
            if (await altePersonenUebernehmen() > 0) {
                return;
            }

        }

        await personenSynchronisieren();

    } catch (fehler) {

        fehlerMelden("Personen konnten nicht abgeglichen werden", fehler);

    }

}

function fehlerMelden(text, fehler) {

    console.error(text + ":", fehler);

    let box = document.getElementById("kalFehlerbanner");

    if (!box) {
        box = document.createElement("div");
        box.id = "kalFehlerbanner";
        box.style.cssText =
            "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:50;" +
            "background:var(--rot);color:#fff;padding:10px 16px;border-radius:10px;" +
            "font-size:0.85rem;max-width:90vw;box-shadow:0 6px 20px rgba(0,0,0,.25)";
        document.body.appendChild(box);
    }

    box.textContent = "⚠️ " + text + ".";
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
        farbe: FARBEN.some(f => f.id === roh.farbe) ? roh.farbe : null,
        quelle: roh.quelle || "ereignis"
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

        if (e) {
            liste.push(e);
        }

    });

    Object.entries(tageDaten).forEach(([tagId, daten]) => {

        const text = String(daten.aktivitaet || "").trim();

        if (!text) {
            return;
        }

        liste.push(normalisiert({
            id: "tag:" + tagId,
            titel: text,
            vonDatum: tagId,
            bisDatum: tagId,
            ganztags: true,
            quelle: "tagesnotiz"
        }));

    });

    return liste;

}

function ereignisFarbe(e) {

    if (e.farbe) {
        return FARBEN.find(f => f.id === e.farbe).wert;
    }

    // Ohne ausdrückliche Wahl: Ereignisse mit erkannten Personen bekommen
    // das Kalender-Rot (wie früher die Personen-Balken), alles andere die
    // neutrale Ereignisfarbe.
    const hatNamen = namenAusText(e.titel, erkennungsNamen()).length > 0;

    return FARBEN.find(f => f.id === (hatNamen ? PERSONEN_FARBE : STANDARD_FARBE)).wert;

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

}

function periodenTitel() {

    if (ansicht === "tag") {

        const d = anker;
        const wt = WOCHENTAGE_LANG[(d.getDay() + 6) % 7];

        return istHandy()
            ? `${wt.slice(0, 2)}, ${d.getDate()}. ${MONATE[d.getMonth()].slice(0, 3)}`
            : `${wt}, ${d.getDate()}. ${MONATE[d.getMonth()]} ${d.getFullYear()}`;

    }

    if (ansicht === "monat") {
        return `${MONATE[anker.getMonth()]} ${anker.getFullYear()}`;
    }

    const montag = montagDerWoche(anker);
    const sonntag = tagePlus(montag, 6);

    if (montag.getMonth() === sonntag.getMonth()) {
        return `${MONATE[montag.getMonth()]} ${montag.getFullYear()}`;
    }

    const jahr = montag.getFullYear() === sonntag.getFullYear()
        ? ` ${sonntag.getFullYear()}`
        : ` ${montag.getFullYear()}/${String(sonntag.getFullYear()).slice(2)}`;

    return `${MONATE[montag.getMonth()].slice(0, 3)}. – ${MONATE[sonntag.getMonth()].slice(0, 3)}.${jahr}`;

}

// --- Tages- und Wochenansicht ---

function renderZeitraster(tagIds) {

    const liste = alleEreignisse();
    const spalten = tagIds.length;
    const vonId = tagIds[0];
    const bisId = tagIds[tagIds.length - 1];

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

    const ganztagsHtml =
        `<div class="kal-ganztags-label" style="grid-row:1 / span ${zeilen}">ganztägig</div>` +
        tagIds.map((id, i) =>
            `<div class="kal-ganztags-fuell" data-datum="${id}" style="grid-column:${i + 2};grid-row:1 / span ${zeilen}"></div>`
        ).join("") +
        platziert.map(b => `
            <div class="kal-balken"
                 data-id="${escapeHtml(b.e.id)}"
                 data-modus="tage"
                 style="--ev-farbe:${ereignisFarbe(b.e)};grid-column:${b.vonIdx + 2} / span ${b.bisIdx - b.vonIdx + 1};grid-row:${b.zeile + 1}"
                 title="${escapeHtml(b.e.titel)}">${escapeHtml(b.e.titel)}</div>
        `).join("");

    const stundenHtml =
        `<div class="kal-stundenspalte">` +
        Array.from({ length: 23 }, (_, i) => i + 1).map(h =>
            `<div class="kal-stundenlabel" style="top:${(h / 24) * 100}%">${pad(h)}:00</div>`
        ).join("") +
        `</div>` +
        tagIds.map(id => renderTagspalte(liste, id)).join("");

    buehneEl.innerHTML = `
        <div class="kal-zeit" style="--spalten:${spalten}">
            <div class="kal-zeit-scroll" id="kalZeitScroll">
                <div class="kal-kopfraster">${kopfHtml}</div>
                <div class="kal-ganztags">${ganztagsHtml}</div>
                <div class="kal-stundenraster">${stundenHtml}</div>
            </div>
        </div>
    `;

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
        const zeitText = `${zeitKurz(t.vonMin)}–${zeitKurz(t.bisMin)}`;

        return `
            <div class="kal-ereignis ${dauer < 45 ? "kurz" : ""}"
                 data-id="${escapeHtml(t.id)}"
                 data-modus="zeit"
                 style="--ev-farbe:${ereignisFarbe(t)};top:${(t.vonMin / 1440) * 100}%;height:${(dauer / 1440) * 100}%;left:calc(${links}% + 2px);width:calc(${breite}% - 4px)"
                 title="${escapeHtml(zeitText + " " + t.titel)}">
                <span class="kal-ev-titel">${escapeHtml(t.titel)}</span>
                <span class="kal-ev-zeit">${zeitText}</span>
                <div class="kal-griff" data-modus="groesse"></div>
            </div>
        `;

    }).join("");

    return `
        <div class="kal-tagspalte ${istHeute(tagId) ? "heute" : ""}" data-datum="${tagId}" data-spalte="1">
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

            return `<div class="kal-monat-zelle ${fremd ? "ausserhalb" : ""} ${id === gewaehlterTag ? "gewaehlt" : ""}" data-datum="${id}" data-zelle="1"></div>`;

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
            .map(b => monatsEintragHtml(b))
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

function monatsEintragHtml(b) {

    const stil = `--ev-farbe:${ereignisFarbe(b.e)};grid-column:${b.vonIdx + 1} / span ${b.bisIdx - b.vonIdx + 1};grid-row:${b.zeile + 1}`;

    if (istBalken(b.e)) {

        return `
            <div class="kal-balken" data-id="${escapeHtml(b.e.id)}" data-modus="tage"
                 style="${stil}" title="${escapeHtml(b.e.titel)}">${escapeHtml(b.e.titel)}</div>
        `;

    }

    return `
        <div class="kal-punkt-ereignis" data-id="${escapeHtml(b.e.id)}" data-modus="tage"
             style="${stil}" title="${escapeHtml(b.e.titel)}">
            <span class="kal-punkt"></span>
            <span class="kal-ev-zeit">${zeitKurz(b.e.vonMin)}</span>
            <span class="kal-ev-titel">${escapeHtml(b.e.titel)}</span>
        </div>
    `;

}

function renderTagesliste(liste) {

    const d = idZuDatum(gewaehlterTag);
    const eintraege = nachZeitSortiert(ereignisseAmTag(liste, gewaehlterTag));

    const inhalt = eintraege.length
        ? eintraege.map(e => `
            <div class="kal-listeneintrag" data-id="${escapeHtml(e.id)}" style="--ev-farbe:${ereignisFarbe(e)}">
                <span class="kal-le-zeit">${istBalken(e) ? "ganztägig" : zeitKurz(e.vonMin)}</span>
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
        return;
    }

    if (imFeld || e.metaKey || e.ctrlKey || e.altKey) {
        return;
    }

    const editorOffen = !document.getElementById("ereignisOverlay").classList.contains("hidden");

    if (editorOffen) {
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

let zug = null;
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
        if (zug && zug.aktiv) {
            e.preventDefault();
        }
    }, { passive: false });

    buehneEl.addEventListener("touchstart", wischStart, { passive: true });
    buehneEl.addEventListener("touchend", wischEnde, { passive: true });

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
        ereignisOeffnen(eintrag.dataset.id);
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
        return;
    }

    const ereignis = findeEreignis(el.dataset.id);

    if (!ereignis) {
        return;
    }

    zug = {
        el,
        ereignis,
        modus: e.target.closest(".kal-griff") ? "groesse" : el.dataset.modus,
        zeigerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startDatum: datumUnterZeiger(e) || ereignis.vonId,
        dauer: ereignis.bisMin - ereignis.vonMin,
        aktiv: false,
        verschoben: false,
        ziel: null,
        timer: null
    };

    // Auf dem Handy erst nach kurzem Halten ziehen, damit normales
    // Scrollen und Wischen weiter funktionieren.
    if (e.pointerType === "touch") {
        zug.timer = setTimeout(zugAktivieren, 350);
    }

}

function zugAktivieren() {

    if (!zug || zug.aktiv) {
        return;
    }

    zug.aktiv = true;
    zug.el.classList.add("zieht");
    zug.el.style.pointerEvents = "none";
    navigator.vibrate?.(8);

}

function aufZeigerBewegung(e) {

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

    if (zug.modus === "groesse") {

        const bisMin = Math.max(
            alt.vonMin + RASTER_MINUTEN,
            Math.min(1440, raster(alt.bisMin + dy / pixelProMinute()))
        );

        zug.ziel = { vonId: alt.vonId, bisId: alt.bisId, vonMin: alt.vonMin, bisMin };
        zug.el.style.height = ((bisMin - alt.vonMin) / 1440) * 100 + "%";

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

        zug.el.style.transform = `translate(${dx}px, ${dy}px)`;

    }

    zug.ziel = ziel;

}

function aufZeigerAufwaerts(e) {

    if (!zug || e.pointerId !== zug.zeigerId) {
        return;
    }

    const beendet = zug;
    zug = null;

    clearTimeout(beendet.timer);
    zugAufraeumen(beendet);

    if (!beendet.aktiv || !beendet.verschoben || !beendet.ziel) {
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

    ereignisVerschieben(alt, ziel).catch(fehler =>
        fehlerMelden("Ereignis konnte nicht verschoben werden", fehler)
    );

}

function zugVerwerfen() {

    if (!zug) {
        return;
    }

    clearTimeout(zug.timer);
    zugAufraeumen(zug);
    zug = null;
    render();

}

function zugAufraeumen(z) {

    z.el.classList.remove("zieht");
    z.el.style.pointerEvents = "";
    z.el.style.transform = "";
    z.el.style.height = "";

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

    if (!wisch || zug?.aktiv) {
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
        farben: document.getElementById("ereignisFarben"),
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
    f.titel.addEventListener("input", personenBereichAktualisieren);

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

    f.farben.addEventListener("click", e => {

        const knopf = e.target.closest("button[data-farbe]");

        if (!knopf) {
            return;
        }

        editorZustand.farbe = editorZustand.farbe === knopf.dataset.farbe ? null : knopf.dataset.farbe;
        farbreiheAktualisieren();

    });

    f.personen.addEventListener("click", aufPersonenKlick);

}

function zeitfelderAktualisieren() {

    const f = editorFelder();
    const ganztags = f.ganztags.checked;

    f.vonZeit.classList.toggle("hidden", ganztags);
    f.bisZeit.classList.toggle("hidden", ganztags);

}

function farbreiheAktualisieren() {

    const f = editorFelder();

    f.farben.innerHTML = FARBEN.map(farbe => `
        <button type="button" data-farbe="${farbe.id}"
                class="${editorZustand?.farbe === farbe.id ? "aktiv" : ""}"
                style="--ev-farbe:${farbe.wert}" title="Farbe ${farbe.id}"></button>
    `).join("");

}

function personenBereichAktualisieren() {

    const f = editorFelder();

    if (!editorZustand) {
        return;
    }

    const namen = erkennungsNamen();
    const titel = f.titel.value;
    const erkannt = namenAusText(titel, namen);
    const kandidaten = namensKandidaten(titel, namen).slice(0, 8);

    const erkanntHtml = erkannt.length
        ? `<div class="kal-chipreihe">${erkannt.map(n =>
            `<button type="button" class="kal-chip" data-weg="${escapeHtml(n)}" title="Ist keine Person – aus der Namensliste entfernen">${escapeHtml(n)} ✕</button>`
        ).join("")}</div>`
        : `<div class="kal-chipreihe"><span>keine</span></div>`;

    const neuHtml = kandidaten.length
        ? `<div class="kal-chipreihe">${kandidaten.map(k =>
            `<button type="button" class="kal-chip kal-chip-neu" data-neu="${escapeHtml(k.name)}" title="Als Person merken">+ ${escapeHtml(k.name)}</button>`
        ).join("")}</div>`
        : "";

    f.personen.innerHTML = `
        <div>Erkannte Personen (für Menüplan &amp; Einkaufsliste):</div>
        ${erkanntHtml}
        ${neuHtml ? `<div style="margin-top:10px">Neu – ist das eine Person?</div>${neuHtml}` : ""}
    `;

}

async function aufPersonenKlick(e) {

    const neu = e.target.closest("[data-neu]");
    const weg = e.target.closest("[data-weg]");

    try {

        if (neu) {
            await namenHinzufuegen(db, neu.dataset.neu);
        } else if (weg && confirm(`"${weg.dataset.weg}" nicht mehr als Person behandeln?`)) {
            await namenEntfernen(db, weg.dataset.weg);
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
        bisId: tagId,
        ganztags,
        vonMin,
        bisMin: Math.min(1440, vonMin + 60),
        farbe: null,
        quelle: "ereignis"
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

    editorZustand = { id: e.id, quelle: e.quelle, farbe: e.farbe, alterTagId: e.vonId };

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
    farbreiheAktualisieren();
    personenBereichAktualisieren();

    f.overlay.classList.remove("hidden");

    if (!e.id) {
        setTimeout(() => f.titel.focus(), 50);
    }

}

function schliesseEditor() {

    editorZustand = null;
    document.getElementById("ereignisOverlay").classList.add("hidden");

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
        notiz: f.notiz.value.trim() || deleteField(),
        farbe: editorZustand.farbe || deleteField(),
        vonZeit: ganztags ? deleteField() : vonZeit,
        bisZeit: ganztags ? deleteField() : bisZeit
    };

    try {

        if (!editorZustand.id || editorZustand.quelle === "tagesnotiz") {

            // Neu – oder eine alte Tagesnotiz, die beim ersten Bearbeiten
            // zu einem richtigen Ereignis wird.
            daten.erstelltAm = serverTimestamp();
            await setDoc(doc(collection(db, "ereignisse")), daten);

            if (editorZustand.quelle === "tagesnotiz") {
                await setDoc(doc(db, "tage", editorZustand.alterTagId), { aktivitaet: "" }, { merge: true });
            }

        } else {

            await setDoc(doc(db, "ereignisse", editorZustand.id), daten, { merge: true });

        }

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

        if (editorZustand.quelle === "tagesnotiz") {
            await setDoc(doc(db, "tage", editorZustand.alterTagId), { aktivitaet: "" }, { merge: true });
        } else {
            await deleteDoc(doc(db, "ereignisse", editorZustand.id));
        }

        schliesseEditor();

    } catch (fehler) {

        fehlerMelden("Ereignis konnte nicht gelöscht werden", fehler);

    }

}

// Verschieben/Grösse ändern per Ziehen
async function ereignisVerschieben(alt, ziel) {

    const daten = {
        vonDatum: ziel.vonId,
        bisDatum: ziel.bisId,
        vonZeit: alt.ganztags ? deleteField() : zeitAusMinuten(ziel.vonMin),
        bisZeit: alt.ganztags ? deleteField() : zeitAusMinuten(ziel.bisMin)
    };

    if (alt.quelle === "tagesnotiz") {

        await setDoc(doc(collection(db, "ereignisse")), {
            ...daten,
            titel: alt.titel,
            ganztags: true,
            erstelltAm: serverTimestamp()
        });

        await setDoc(doc(db, "tage", alt.vonId), { aktivitaet: "" }, { merge: true });

        return;

    }

    await setDoc(doc(db, "ereignisse", alt.id), daten, { merge: true });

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
                `<button type="button" class="kal-chip" data-weg="${escapeHtml(n)}">${escapeHtml(n)} ✕</button>`
            ).join("")}</div>
        `
        : `<p class="hinweis-text">Noch keine Namen gelernt.</p>`;

    box.onclick = aufPersonenKlick;

    document.getElementById("hilfeOverlay").classList.remove("hidden");

}

function hilfeSchliessen() {
    document.getElementById("hilfeOverlay").classList.add("hidden");
}

// ============================================================
// Personen aus den Ereignistiteln ableiten
//
// Menüplan und Einkaufsliste lesen weiterhin tage/{datum}.personen.
// Dieses Feld wird nicht mehr von Hand gepflegt, sondern hier aus den
// Ereignistiteln nachgeführt – bewusst nur aus dem Titel, nicht aus der
// Notiz, damit "Geschenk für Anna kaufen" niemanden anwesend meldet.
// ============================================================

function syncFenster() {
    return {
        vonId: datumZuId(tagePlus(heute, SYNC_VON_TAGE)),
        bisId: datumZuId(tagePlus(heute, SYNC_BIS_TAGE))
    };
}

// Map "YYYY-MM-DD" -> Set(Namen), aus allen Ereignissen im Fenster.
function namenProTag(vonId, bisId, namen) {

    const karte = new Map();

    alleEreignisse().forEach(e => {

        const treffer = namenAusText(e.titel, namen);

        if (treffer.length === 0) {
            return;
        }

        // Auf das Fenster zuschneiden: spaeterer der beiden Anfaenge,
        // frueheres der beiden Enden.
        const von = tageZwischen(vonId, e.vonId) > 0 ? e.vonId : vonId;
        const bis = tageZwischen(e.bisId, bisId) > 0 ? e.bisId : bisId;

        let id = von;

        for (let i = 0; tageZwischen(id, bis) >= 0 && i < 800; i += 1) {

            const menge = karte.get(id) || new Set();
            treffer.forEach(n => menge.add(n));
            karte.set(id, menge);
            id = idPlus(id, 1);

        }

    });

    return karte;

}

async function personenSynchronisieren() {

    const fenster = syncFenster();
    const vonId = fenster.vonId;
    const bisId = fenster.bisId;
    const abgeleitet = namenProTag(vonId, bisId, erkennungsNamen());

    const zuPruefen = new Set(abgeleitet.keys());

    Object.entries(tageDaten).forEach(([id, daten]) => {

        const hatPersonen = (daten.personen || []).length > 0;

        if (hatPersonen && tageZwischen(vonId, id) >= 0 && tageZwischen(id, bisId) >= 0) {
            zuPruefen.add(id);
        }

    });

    const sortiert = liste => [...liste].sort((a, b) => a.localeCompare(b, "de"));
    const aenderungen = [];

    zuPruefen.forEach(id => {

        const neu = sortiert(abgeleitet.get(id) || []);
        const alt = sortiert(tageDaten[id]?.personen || []);

        if (neu.join(" ") !== alt.join(" ")) {
            aenderungen.push({ id, personen: neu });
        }

    });

    if (aenderungen.length === 0) {
        return;
    }

    for (let i = 0; i < aenderungen.length; i += 400) {

        const batch = writeBatch(db);

        aenderungen.slice(i, i + 400).forEach(a => {
            batch.set(doc(db, "tage", a.id), { personen: a.personen }, { merge: true });
        });

        await batch.commit();

    }

    console.log("Kalender: Personen für " + aenderungen.length + " Tag(e) nachgeführt.");

}

// Einmalige Übernahme der alten, von Hand gesetzten Personen-Balken: jeder
// zusammenhängende Lauf eines Namens wird zu einem ganztägigen Ereignis.
// Die Dokument-ID ist aus Name und Startdatum abgeleitet, damit mehrfaches
// Ausführen (auch aus zwei offenen Tabs) nichts doppelt anlegt.
async function altePersonenUebernehmen() {

    const fenster = syncFenster();
    const vonId = fenster.vonId;
    const bisId = fenster.bisId;
    const imFenster = id => tageZwischen(vonId, id) >= 0 && tageZwischen(id, bisId) >= 0;

    const ausTagen = new Set();

    Object.entries(tageDaten).forEach(([id, daten]) => {

        if (!imFenster(id)) {
            return;
        }

        (daten.personen || []).forEach(name => {
            if (typeof name === "string" && name.trim()) {
                ausTagen.add(name.trim());
            }
        });

    });

    if (ausTagen.size === 0) {
        return 0;
    }

    const nochNichtGelernt = [...ausTagen].filter(n => !gelernteNamen.includes(n));

    if (nochNichtGelernt.length > 0) {
        await namenHinzufuegen(db, nochNichtGelernt);
    }

    const abgedeckt = namenProTag(vonId, bisId, [...ausTagen]);
    const laeufe = [];

    ausTagen.forEach(name => {

        let lauf = null;
        let id = vonId;

        for (let i = 0; tageZwischen(id, bisId) >= 0 && i < 800; i += 1) {

            const stehtImTag = (tageDaten[id]?.personen || []).includes(name);
            const schonAlsEreignis = abgedeckt.get(id)?.has(name);

            if (stehtImTag && !schonAlsEreignis) {

                lauf = lauf || { name, vonId: id, bisId: id };
                lauf.bisId = id;

            } else if (lauf) {

                laeufe.push(lauf);
                lauf = null;

            }

            id = idPlus(id, 1);

        }

        if (lauf) {
            laeufe.push(lauf);
        }

    });

    if (laeufe.length === 0) {
        return 0;
    }

    if (laeufe.length > 250) {
        console.warn("Kalender: unerwartet viele alte Personen-Einträge, Übernahme übersprungen.", laeufe.length);
        return 0;
    }

    const batch = writeBatch(db);

    laeufe.forEach(lauf => {

        const schluessel = "p-" + normalisieren(lauf.name).replace(/[^a-z0-9]/g, "") + "-" + lauf.vonId;

        batch.set(doc(db, "ereignisse", schluessel), {
            titel: lauf.name,
            vonDatum: lauf.vonId,
            bisDatum: lauf.bisId,
            ganztags: true,
            farbe: PERSONEN_FARBE,
            erstelltAm: serverTimestamp()
        }, { merge: true });

    });

    await batch.commit();

    console.log("Kalender: " + laeufe.length + " alte Personen-Einträge als Ereignis übernommen.");

    return laeufe.length;

}

// Offene Dialoge nach einer Datenänderung nachziehen (z.B. frisch
// gelernter Name -> Chips im Editor und in der Hilfe).
function overlaysAktualisieren() {

    if (editorZustand) {
        personenBereichAktualisieren();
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
