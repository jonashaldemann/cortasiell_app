// Prüft die Zusammenführungs-Logik aus shared/speicher.js.
//
//     node werkzeuge/speicher-pruefung.mjs
//
// Daran hängt, ob zwei Geräte, die gleichzeitig etwas ändern, sich
// gegenseitig überschreiben - darum lohnt sich der Test, obwohl die App
// sonst ohne Testgerüst auskommt.
//
// shared/speicher.js lässt sich nicht direkt importieren (das Modul
// greift beim Laden auf localStorage und location zu, die es in Node
// nicht gibt), deshalb werden die beiden reinen Funktionen aus der Datei
// herausgeschnitten. So kann der Test nicht gegen eine veraltete Kopie
// laufen.

import { readFileSync } from "node:fs";

const quelle = readFileSync(new URL("../shared/speicher.js", import.meta.url), "utf-8");

function funktionHolen(name) {

    const start = quelle.indexOf("function " + name);

    if (start < 0) {
        throw new Error(`Funktion "${name}" nicht in shared/speicher.js gefunden`);
    }

    return quelle.slice(start, quelle.indexOf("\n}\n", start) + 3);

}

const { zusammenfuehren, grabsteineAufraeumen } = await import(
    "data:text/javascript," + encodeURIComponent(
        "const GRABSTEIN_TAGE = 30;\n" +
        funktionHolen("zusammenfuehren") +
        funktionHolen("grabsteineAufraeumen") +
        "export { zusammenfuehren, grabsteineAufraeumen };"
    )
);

let fehler = 0;

function pruefe(name, ist, soll) {

    if (JSON.stringify(ist) === JSON.stringify(soll)) {
        console.log("✓", name);
        return;
    }

    fehler += 1;
    console.log("✗", name);
    console.log("   ist: ", JSON.stringify(ist));
    console.log("   soll:", JSON.stringify(soll));

}

const alt = { id: "a", text: "alt", updatedAt: "2026-01-01T00:00:00Z" };
const neu = { id: "a", text: "neu", updatedAt: "2026-02-01T00:00:00Z" };

pruefe("neuerer lokaler Stand gewinnt",
    zusammenfuehren([alt], [neu]).map(e => e.text), ["neu"]);

pruefe("neuerer Serverstand gewinnt",
    zusammenfuehren([neu], [alt]).map(e => e.text), ["neu"]);

pruefe("nur lokal bekannter Eintrag bleibt",
    zusammenfuehren([], [{ id: "b", updatedAt: "2026-01-01T00:00:00Z" }]).map(e => e.id), ["b"]);

pruefe("nur auf dem Server bekannter Eintrag bleibt",
    zusammenfuehren([{ id: "c", updatedAt: "2026-01-01T00:00:00Z" }], []).map(e => e.id), ["c"]);

pruefe("zwei Geräte, verschiedene Einträge – beide bleiben",
    zusammenfuehren([{ id: "x", updatedAt: "1" }], [{ id: "y", updatedAt: "1" }]).map(e => e.id).sort(),
    ["x", "y"]);

// Der wichtigste Fall: ein Gerät mit altem Stand kennt die Löschung nicht
// und würde den Eintrag ohne Grabstein einfach zurückschreiben.
pruefe("Grabstein schlägt alten lokalen Stand",
    zusammenfuehren([{ id: "a", _geloescht: true, updatedAt: "2026-03-01T00:00:00Z" }], [alt])
        .map(e => Boolean(e._geloescht)),
    [true]);

pruefe("frischer Grabstein bleibt liegen",
    grabsteineAufraeumen([{ id: "a", _geloescht: true, updatedAt: new Date().toISOString() }]).length, 1);

pruefe("alter Grabstein wird entfernt",
    grabsteineAufraeumen([{ id: "a", _geloescht: true, updatedAt: "2020-01-01T00:00:00Z" }]).length, 0);

pruefe("normaler Eintrag wird nie entfernt",
    grabsteineAufraeumen([{ id: "a", updatedAt: "2020-01-01T00:00:00Z" }]).length, 1);

console.log(fehler === 0
    ? "\nAlle Prüfungen bestanden."
    : `\n${fehler} Prüfung(en) fehlgeschlagen.`);

process.exit(fehler ? 1 : 0);
