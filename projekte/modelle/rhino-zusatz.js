// ============================================================
// Was der Rhino3dmLoader von three.js NICHT herausgibt:
// Schnittebenen und gespeicherte Ansichten.
//
// Warum eine zweite Lesung nötig ist:
//
// - Schnittebenen (ClipPlane) kennt der Loader gar nicht. Sie fallen
//   in seinen "default"-Zweig, er notiert "Conversion not implemented"
//   und lässt das Objekt fallen - es kommt also nie bei uns an.
// - Gespeicherte Ansichten reicht er zwar als Namen durch
//   (userData.namedViews), aber ohne Kamera: seine Umwandlung in
//   schlichte Daten überspringt gewrappte C++-Objekte, und genau so
//   eines ist der Viewport einer Ansicht.
//
// Deshalb liest dieses Modul die Datei ein zweites Mal, direkt mit
// rhino3dm. Das ist billiger, als es klingt: gemessen 14 ms für eine
// 0.8-MB-Datei und 11 ms für eine mit 220'000 Punkten - fromByteArray
// liest die Struktur, nicht jede Koordinate.
//
// Gelesen wird in einem eigenen Worker, der danach beendet wird, und
// zwar wegen des Speichers: rhino3dm legt die Datei in einem
// WebAssembly-Speicher ab, und der schrumpft nie wieder - er bliebe
// für den Rest des Besuchs liegen, bei einem 320-MB-Modell also
// mehrere hundert Megabyte. Auf dem iPhone reicht das, damit Safari
// den Tab abräumt. Ein beendeter Worker gibt alles zurück.
//
// Der Puffer wird in den Worker übertragen und von dort wieder
// zurück - übertragen, nicht kopiert, sonst wäre nichts gewonnen.
//
// Die Zahlen hier sind Modellkoordinaten, so wie sie in der Datei
// stehen. Dass der Betrachter das Modell um seine Mitte schiebt,
// weiss dieses Modul nicht - das rechnet betrachter.js um.
// ============================================================

// Dieselbe Fassung wie in betrachter.js - beide greifen auf dasselbe
// WebAssembly zu, der Browser lädt es nur einmal.
const RHINO_BASIS = "https://cdn.jsdelivr.net/npm/rhino3dm@9.2.0/";
const RHINO_JS = RHINO_BASIS + "rhino3dm.js";

// Der Worker als Text. Er bekommt den Puffer, liest Schnittebenen und
// Ansichten heraus und schickt beides samt Puffer zurück.
// Rhino kennzeichnet "nicht gesetzt" nicht mit null, sondern mit
// ON_UNSET_VALUE - der Zahl -1.23432101234321e+308. Wer das nicht
// prüft, bekommt einen Punkt zurück, der formal existiert und jede
// Rechnung vergiftet (gemessen beim targetPoint einer Ansicht, die
// in Rhino nie bewegt wurde).
function istZahl(wert) {
    return Number.isFinite(wert) && Math.abs(wert) < 1e30;
}

// rhino3dm gibt Punkte und Vektoren als { X, Y, Z } heraus.
function punkt(p) {

    if (!p || !istZahl(p.X) || !istZahl(p.Y) || !istZahl(p.Z)) {
        return null;
    }

    return { x: p.X, y: p.Y, z: p.Z };

}

function laenge(v) {
    return v ? Math.hypot(v.x, v.y, v.z) : 0;
}

function workerQuelle() {

    // Die Lesefunktionen werden als Quelltext in den Worker gestellt -
    // erst deklarieren, dann beim Namen rufen. (Eine Deklaration mit
    // angehängten Klammern ist kein Aufruf, sondern ein Syntaxfehler.)
    const helfer = [istZahl, punkt, laenge, schnitteLesen, ansichtenLesen]
        .map(f => f.toString())
        .join("\n\n");

    return `
        importScripts(${JSON.stringify(RHINO_JS)});

        ${"$"}{helfer}

        // Der Worker läuft unter einer blob:-Adresse. rhino3dm sucht
        // seine .wasm-Datei sonst relativ dazu und scheitert mit
        // "Invalid URL" - locateFile sagt ihm, wo sie wirklich liegt.
        const bereit = rhino3dm({ locateFile: (name) => ${JSON.stringify(RHINO_BASIS)} + name });

        self.onmessage = async (nachricht) => {

            const puffer = nachricht.data;
            let doc = null;

            try {

                const rhino = await bereit;

                doc = rhino.File3dm.fromByteArray(new Uint8Array(puffer));

                const schnitte = schnitteLesen(rhino, doc);
                const ansichten = ansichtenLesen(doc);

                self.postMessage({ schnitte, ansichten, puffer }, [puffer]);

            } catch (fehler) {

                self.postMessage({ fehler: String(fehler), puffer }, [puffer]);

            } finally {

                doc?.delete?.();

            }

        };
    `.replace("${helfer}", helfer);

}

/**
 * Liest Schnittebenen und gespeicherte Ansichten aus einer
 * .3dm-Datei.
 *
 * Gibt { schnitte, ansichten } zurück; schlägt das Lesen fehl, sind
 * beide leer - der Betrachter soll deswegen nicht stehenbleiben.
 */
export async function zusatzLesen(arrayBuffer) {

    const quelle = URL.createObjectURL(new Blob([workerQuelle()], { type: "text/javascript" }));
    const worker = new Worker(quelle);

    try {

        const antwort = await new Promise((fertig, scheitern) => {

            worker.onmessage = nachricht => fertig(nachricht.data);
            worker.onerror = fehler => scheitern(new Error(fehler.message || "Worker-Fehler"));

            worker.postMessage(arrayBuffer, [arrayBuffer]);

        });

        if (antwort.fehler) {
            console.warn("Zusatzangaben nicht lesbar:", antwort.fehler);
        }

        return {
            schnitte: antwort.schnitte || [],
            ansichten: antwort.ansichten || [],
            puffer: antwort.puffer
        };

    } catch (fehler) {

        // Ohne Zusatzangaben lässt sich das Modell trotzdem anschauen -
        // aber der Puffer ist dann im Worker geblieben und das Modell
        // nicht mehr ladbar. Deshalb weitergeben, nicht verschlucken.
        console.warn("Zusatz-Worker gescheitert:", fehler);
        throw fehler;

    } finally {

        // Hier geht der WebAssembly-Speicher wirklich zurück.
        worker.terminate();
        URL.revokeObjectURL(quelle);

    }

}

function schnitteLesen(rhino, doc) {

    // Eine Schnittebene in Rhino trägt oft keinen Objektnamen, wohl
    // aber einen Ebenennamen - den nehmen wir dann. Sonst stünde im
    // Auswahlfeld bloss "Schnitt 1", und niemand wüsste, welcher.
    const ebenenNamen = [];

    for (let i = 0; i < doc.layers.count; i += 1) {
        const ebene = doc.layers.get(i);
        ebenenNamen[i] = ebene?.fullPath || ebene?.name || "";
    }

    const gefunden = [];

    for (const objekt of doc.objects) {

        const geometrie = objekt.geometry;

        if (!geometrie) {
            continue;
        }

        if (geometrie.objectType !== rhino.ObjectType.ClipPlane) {
            continue;
        }

        // tryGetPlane gibt [gelungen, Plane] zurück; die Normale der
        // Ebene ist ihre ZAxis (eine eigene "normal"-Eigenschaft hat
        // rhino3dm hier nicht).
        const versuch = typeof geometrie.tryGetPlane === "function" ? geometrie.tryGetPlane() : null;

        if (!Array.isArray(versuch) || !versuch[0]) {
            console.warn("Schnittebene ohne lesbare Ebene übersprungen:", objekt.attributes?.name);
            continue;
        }

        const ebene = versuch[1];
        const normale = punkt(ebene.ZAxis);

        if (laenge(normale) < 1e-9) {
            continue;
        }

        const merkmale = objekt.attributes;

        gefunden.push({
            name: merkmale?.name
                || ebenenNamen[merkmale?.layerIndex ?? -1]
                || `Schnitt ${gefunden.length + 1}`,
            ursprung: punkt(ebene.Origin),
            normale
        });

    }

    return gefunden;

}

function ansichtenLesen(doc) {

    const tabelle = doc.namedViews;
    const gefunden = [];

    for (let i = 0; i < tabelle.count; i += 1) {

        const ansicht = tabelle.get(i);
        const sicht = ansicht?.viewport;

        if (!sicht) {
            continue;
        }

        const kamera = punkt(sicht.cameraLocation);
        const richtung = punkt(sicht.cameraDirection);

        if (!kamera || laenge(richtung) < 1e-9) {
            continue;
        }

        // Rhino führt den Drehpunkt der Ansicht mit - damit dreht sich
        // der Betrachter nachher um dasselbe wie in Rhino.
        // Nicht jede Ansicht hat einen - dann zeigt der Blick eben
        // dorthin, wohin die Kamera schaut.
        const zielPunkt = punkt(sicht.targetPoint);

        const ziel = zielPunkt && laenge({
            x: zielPunkt.x - kamera.x,
            y: zielPunkt.y - kamera.y,
            z: zielPunkt.z - kamera.z
        }) > 1e-6
            ? zielPunkt
            : { x: kamera.x + richtung.x, y: kamera.y + richtung.y, z: kamera.z + richtung.z };

        // Brennweite einer 35-mm-Kamera; Rhino schreibt hier auch
        // Unsinn hinein (0 bei einer Parallelansicht), deshalb nur
        // plausible Werte übernehmen.
        const linse = Number(sicht.camera35mmLensLength) || 0;

        gefunden.push({
            name: ansicht.name || `Ansicht ${gefunden.length + 1}`,
            kamera,
            ziel,
            oben: punkt(sicht.cameraUp) || { x: 0, y: 0, z: 1 },
            parallel: Boolean(sicht.isParallelProjection),
            blickwinkel: linse >= 8 && linse <= 400
                ? (2 * Math.atan(12 / linse) * 180) / Math.PI
                : 0
        });

    }

    return gefunden;

}
