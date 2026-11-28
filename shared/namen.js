// ============================================================
// Namenserkennung für Kalendereinträge.
//
// Idee: Kalendertexte werden frei getippt ("Alfred & Stella da",
// "Ferien mit Anna, Tim und Oma") – trotzdem sollen Menüplan und
// Einkaufsliste wissen, wer an welchem Tag anwesend ist.
//
// Dafür führt die App eine gelernte Namensliste
// (konfiguration/namen -> optionen). Alles, was dort steht, wird in
// beliebigem Fliesstext zuverlässig wiedergefunden – ohne dass eine
// bestimmte Schreibweise nötig wäre. Unbekannte, namensverdächtige
// Wörter werden nur als Vorschlag angeboten ("Ist das eine Person?")
// und erst nach einmaligem Bestätigen dauerhaft mitgelernt.
//
// Bewusst keine KI/Netzwerkabfrage: läuft offline, sofort und
// kostenlos. Die Schnittstelle (namenAusText/namensKandidaten) ist so
// geschnitten, dass sie später gegen eine KI-Variante getauscht werden
// könnte, ohne dass Kalender/Einkaufsliste angefasst werden müssen.
// ============================================================

import { liste } from "./speicher.js";

// Grossgeschriebene Wörter sind im Deutschen die Regel, nicht die
// Ausnahme – ohne Sperrliste würde jedes Substantiv als Personenname
// vorgeschlagen. Die Liste muss nicht vollständig sein: ein Wort, das
// hier fehlt, wird lediglich einmal als Vorschlag angeboten und kann
// weggetippt werden.
const STOPWOERTER = new Set([
    // Zeit
    "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag", "sonntag",
    "januar", "februar", "marz", "april", "mai", "juni", "juli", "august",
    "september", "oktober", "november", "dezember",
    "morgen", "mittag", "abend", "nacht", "vormittag", "nachmittag",
    "woche", "wochenende", "monat", "jahr", "tag", "uhr", "zeit", "termin",
    "fruhling", "sommer", "herbst", "winter", "feiertag", "ferien", "urlaub",
    // Allgemeine Füllwörter, die gross am Satzanfang stehen können
    "alle", "alles", "auch", "aber", "bitte", "danach", "dann", "diese", "dieser",
    "evtl", "eventuell", "erst", "ganz", "gleich", "jede", "jeder", "kein", "keine",
    "nach", "noch", "nur", "oder", "ohne", "sehr", "spater", "und", "vielleicht",
    "viele", "von", "vor", "wenn", "wieder", "achtung", "wichtig", "info", "notiz",
    // Typische Kalenderbegriffe
    "anreise", "abreise", "ankunft", "abfahrt", "abflug", "rckreise", "ruckreise",
    "besuch", "besichtigung", "geburtstag", "hochzeit", "taufe", "beerdigung",
    "sitzung", "meeting", "treffen", "apero", "essen", "abendessen", "mittagessen",
    "zmorge", "zmittag", "znacht", "brunch", "fruhstuck", "kaffee", "znuni",
    "arzt", "zahnarzt", "spital", "physio", "coiffeur", "garage", "service",
    "kino", "konzert", "theater", "fest", "party", "markt", "messe", "kurs",
    "schule", "ferienlager", "lager", "probe", "training", "spiel", "match",
    "ski", "skifahren", "langlauf", "schlitteln", "wandern", "wanderung", "velo",
    "bike", "schwimmen", "sauna", "joggen", "turnen", "golf", "tennis",
    // Haus, Projekt, Handwerk
    "haus", "hutte", "wohnung", "zimmer", "kuche", "bad", "keller", "dach",
    "garten", "terrasse", "balkon", "garage", "werkstatt", "stall", "scheune",
    "projekt", "umbau", "neubau", "renovation", "reparatur", "montage", "lieferung",
    "reinigung", "putzen", "putzfrau", "wasche", "einkauf", "einkaufen", "transport",
    "handwerker", "maler", "schreiner", "elektriker", "sanitar", "kaminfeger",
    "gartner", "architekt", "dachdecker", "zimmermann", "heizung", "strom", "wasser",
    "holz", "material", "offerte", "rechnung", "zahlung", "steuern", "versicherung",
    "gemeinde", "bank", "post", "zug", "flug", "auto", "bus", "taxi", "heli",
    "reserviert", "belegt", "frei", "offen", "geschlossen", "abholen", "bringen",
    "start", "ende", "beginn", "schluss", "deadline", "abgabe", "kontrolle"
]);

// Diakritika entfernen und auf Kleinschreibung bringen, damit "Jörg",
// "Joerg" und "jorg" gleich behandelt werden.
export function normalisieren(text) {

    return String(text ?? "")
        .replace(/ß/g, "ss")
        .replace(/ö/gi, "oe")
        .replace(/ä/gi, "ae")
        .replace(/ü/gi, "ue")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();

}

// Zerlegt einen Text in Wörter. Das Rohwort bleibt erhalten, damit die
// Grossschreibung später noch geprüft werden kann.
export function tokenisieren(text) {

    return String(text ?? "")
        .split(/[^\p{L}]+/u)
        .filter(Boolean)
        .map(roh => ({ roh, norm: normalisieren(roh) }));

}

// Alle bekannten Namen, die in diesem Text vorkommen. Erkennt auch
// mehrteilige Namen ("Anna Maria") und die Genitivform ("Annas Zimmer").
export function namenAusText(text, bekannteNamen) {

    const tokens = tokenisieren(text);

    if (tokens.length === 0) {
        return [];
    }

    const wortfolge = " " + tokens.map(t => t.norm).join(" ") + " ";
    const einzelWoerter = new Set(tokens.map(t => t.norm));
    const gefunden = [];

    for (const name of bekannteNamen || []) {

        const teile = tokenisieren(name).map(t => t.norm);

        if (teile.length === 0) {
            continue;
        }

        if (teile.length === 1) {

            const n = teile[0];

            if (einzelWoerter.has(n) || einzelWoerter.has(n + "s")) {
                gefunden.push(name);
            }

            continue;

        }

        if (wortfolge.includes(" " + teile.join(" ") + " ")) {
            gefunden.push(name);
        }

    }

    return laengsteTreffer([...new Set(gefunden)], wortfolge, tokens);

}

// "Anna Maria" und "Anna" sind beide bekannt und der Text sagt nur
// "Anna Maria kommt" – dann ist nicht zweimal jemand da. Ein kürzerer
// Name fällt weg, wenn er ausschliesslich innerhalb eines längeren
// Treffers vorkommt.
function laengsteTreffer(gefunden, wortfolge, tokens) {

    const laenge = name => tokenisieren(name).length;

    return gefunden.filter(kurz => {

        if (laenge(kurz) > 1) {
            return true;
        }

        const kurzNorm = tokenisieren(kurz)[0]?.norm;

        if (!kurzNorm) {
            return false;
        }

        const vorkommen = tokens.filter(t => t.norm === kurzNorm || t.norm === kurzNorm + "s").length;

        const inLangerem = gefunden
            .filter(lang => lang !== kurz && laenge(lang) > 1)
            .filter(lang => tokenisieren(lang).some(t => t.norm === kurzNorm))
            .reduce((summe, lang) => {
                const nadel = " " + tokenisieren(lang).map(t => t.norm).join(" ") + " ";
                return summe + wortfolge.split(nadel).length - 1;
            }, 0);

        return vorkommen > inLangerem;

    });

}

// Wörter, die wie ein (noch unbekannter) Personenname aussehen.
// "stark" markiert Kandidaten in eindeutigem Personen-Kontext – also
// direkt neben einem bekannten Namen, verbunden mit und/&/+/Komma, oder
// nach "mit". Die werden in der Oberfläche zuerst angeboten.
export function namensKandidaten(text, bekannteNamen) {

    const roh = String(text ?? "");
    const tokens = tokenisieren(roh);
    const bekanntNorm = new Set((bekannteNamen || []).flatMap(n => tokenisieren(n).map(t => t.norm)));
    const kandidaten = new Map();

    tokens.forEach((token, i) => {

        if (token.roh.length < 3) {
            return;
        }

        const ersterBuchstabe = token.roh.charAt(0);

        if (ersterBuchstabe !== ersterBuchstabe.toLocaleUpperCase("de")) {
            return;
        }

        // Auch die Genitivform eines bekannten Namens ("Annas") ist kein
        // neuer Name.
        if (STOPWOERTER.has(token.norm) || bekanntNorm.has(token.norm)) {
            return;
        }

        if (token.norm.endsWith("s") && bekanntNorm.has(token.norm.slice(0, -1))) {
            return;
        }

        // Kontext links/rechts: ein bekannter Name oder ein typisches
        // Verbindungswort macht einen Personennamen deutlich wahrscheinlicher.
        const links = tokens[i - 1];
        const rechts = tokens[i + 1];
        const verbinder = new Set(["und", "mit", "plus", "samt", "sowie"]);

        const nachbarIstName = n => n && bekanntNorm.has(n.norm);
        const nachbarIstVerbinder = n => n && verbinder.has(n.norm);

        // "&", "+" und Komma fallen beim Tokenisieren weg – deshalb direkt
        // im Rohtext nachsehen, ob der Name von so einem Zeichen umgeben ist.
        // Tokens bestehen nur aus Buchstaben, deshalb ist hier kein
        // Regex-Escaping nötig.
        const umgebungsZeichen = new RegExp(
            "[,&+/]\\s*" + token.roh + "|" + token.roh + "\\s*[,&+/]"
        );

        const stark =
            nachbarIstName(links) || nachbarIstName(rechts) ||
            nachbarIstVerbinder(links) || umgebungsZeichen.test(roh);

        const vorhanden = kandidaten.get(token.roh);

        if (!vorhanden || (stark && !vorhanden.stark)) {
            kandidaten.set(token.roh, { name: token.roh, stark: Boolean(stark) });
        }

    });

    return [...kandidaten.values()].sort((a, b) => (b.stark ? 1 : 0) - (a.stark ? 1 : 0));

}

// Wer an welchem Tag da ist, abgeleitet aus den Ereignistiteln. Das
// ersetzt das frueher gespeicherte Feld tage/{datum}.personen: es gibt
// keine abgeleiteten Daten mehr, Kalender, Menueplan und Einkaufsliste
// rechnen jeweils aus derselben Datei.
export function personenProTag(ereignisse, bekannteNamen, vonId, bisId) {

    const karte = new Map();

    ereignisse.forEach(e => {

        if (e.projektId) {
            return;
        }

        const treffer = namenAusText(e.titel, bekannteNamen);

        if (treffer.length === 0) {
            return;
        }

        const von = e.vonDatum < vonId ? vonId : e.vonDatum;
        const bis = (e.bisDatum || e.vonDatum) > bisId ? bisId : (e.bisDatum || e.vonDatum);

        for (let tag = new Date(von + "T12:00:00"); datumAlsId(tag) <= bis; tag.setDate(tag.getDate() + 1)) {

            const id = datumAlsId(tag);
            const menge = karte.get(id) || new Set();

            treffer.forEach(n => menge.add(n));
            karte.set(id, menge);

        }

    });

    return new Map(
        [...karte.entries()].map(([id, menge]) =>
            [id, [...menge].sort((a, b) => a.localeCompare(b, "de"))]
        )
    );

}

function datumAlsId(datum) {

    const pad = n => String(n).padStart(2, "0");

    return `${datum.getFullYear()}-${pad(datum.getMonth() + 1)}-${pad(datum.getDate())}`;

}

// --- Gelernte Namensliste ---
//
// Die Liste liegt in konfiguration.json unter der id "namen" (frueher:
// Firestore konfiguration/namen). Gespeichert wird ueber den gemeinsamen
// Nextcloud-Speicher, siehe shared/speicher.js.

const EINTRAG_ID = "namen";

let konfiguration = null;

function konfigurationHolen() {

    if (!konfiguration) {
        konfiguration = liste("konfiguration");
        konfiguration.start();
    }

    return konfiguration;

}

function namenAusEintraegen(eintraege) {

    const eintrag = eintraege.find(e => e.id === EINTRAG_ID);

    return (eintrag?.werte || [])
        .filter(n => typeof n === "string" && n.trim())
        .map(n => n.trim());

}

export function bekannteNamenAbonnieren(callback) {

    return konfigurationHolen().beiAenderung(eintraege => callback(namenAusEintraegen(eintraege)));

}

export function namenHinzufuegen(namen) {

    const neue = (Array.isArray(namen) ? namen : [namen])
        .map(n => String(n || "").trim())
        .filter(Boolean);

    if (neue.length === 0) {
        return;
    }

    const sammlung = konfigurationHolen();
    const vorhanden = namenAusEintraegen(sammlung.alle());

    sammlung.setzen({
        id: EINTRAG_ID,
        werte: [...new Set([...vorhanden, ...neue])].sort((a, b) => a.localeCompare(b, "de"))
    });

}

export function namenEntfernen(name) {

    const weg = String(name || "").trim();
    const sammlung = konfigurationHolen();

    sammlung.setzen({
        id: EINTRAG_ID,
        werte: namenAusEintraegen(sammlung.alle()).filter(n => n !== weg)
    });

}
