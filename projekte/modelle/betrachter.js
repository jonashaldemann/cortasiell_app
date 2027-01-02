// ============================================================
// Der 3D-Betrachter: three.js auf einer <canvas>, gefüttert mit dem
// Inhalt einer Rhino-Datei (.3dm).
//
// Gelesen wird die 3dm-Datei von rhino3dm (McNeels eigene Bibliothek,
// nach WebAssembly übersetzt) über den Rhino3dmLoader von three.js.
// Beides kommt vom CDN; die Zuordnung der Namen steht in der
// importmap in index.html. Der Loader schickt das Entpacken in einen
// Web Worker - deshalb bleibt die Oberfläche auch bei einer grossen
// Punktwolke bedienbar.
//
// Dieses Modul wird absichtlich erst beim Öffnen eines Modells
// nachgeladen (dynamisches import() in modelle.js): die Übersicht
// soll nicht knapp ein Megabyte three.js herunterladen, nur um ein
// paar Kacheln zu zeigen.
//
// Zwei Eigenheiten von Rhino, die hier geradegebogen werden:
//
// - Rhino rechnet mit Z nach oben, three.js mit Y. Statt das Modell zu
//   drehen (das verdreht Ebenen-Namen und Masse im Kopf des
//   Betrachters) bekommt die Kamera Z als "oben" - OrbitControls
//   kommt damit zurecht.
// - Modelle stehen oft irgendwo im Raum, nicht beim Ursprung. Das
//   Geladene wird deshalb um seine Mitte verschoben, sonst zeigt die
//   Kamera ins Leere.
// ============================================================

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Rhino3dmLoader } from "three/addons/loaders/3DMLoader.js";

// Muss zur three-Version in der importmap passen: der 3DMLoader von
// three 0.188 verlangt rhino3dm 9.2 oder neuer.
const RHINO_BIBLIOTHEK = "https://cdn.jsdelivr.net/npm/rhino3dm@9.2.0/";

// Der Loader startet für jede Datei Web Worker mit rhino3dm darin.
// Nach dem Auspacken werden sie beendet: die Geometrie liegt dann
// längst hier im Hauptthread, während im Worker ein
// WebAssembly-Speicher in der Grösse der Datei zurückbliebe, der nie
// wieder schrumpft. Bei einem 320-MB-Modell ist das der Unterschied
// zwischen "läuft" und "Safari räumt den Tab ab". Der Preis ist die
// knappe Sekunde Startzeit beim nächsten Modell.
let loader = null;

/**
 * Liest eine .3dm-Datei und gibt den fertigen three.js-Baum zurück.
 * Warnungen des Lesers stehen danach in objekt.userData.warnings.
 */
export async function rhinoDateiLesen(arrayBuffer) {

    if (!loader) {
        loader = new Rhino3dmLoader();
        loader.setLibraryPath(RHINO_BIBLIOTHEK);
    }

    // Der Loader sammelt Warnungen in sich selbst und leert sie nie -
    // ohne das hier stünden beim zweiten Modell noch die des ersten da.
    loader.warnings = [];

    try {
        return await loader.parseAsync(arrayBuffer);
    } finally {
        loader.dispose(); // beendet die Worker, gibt deren Speicher frei
        loader = null;
    }

}

// Eine Farbe aus der Palette (shared/farbpalette.css) holen, damit
// Hintergrund und Bodenraster mitwandern, wenn dort die Basisfarbe
// geändert wird - feste Farbwerte sind in dieser App nicht vorgesehen.
//
// Zwei Fallen auf dem Weg:
//
// - getComputedStyle(...).getPropertyValue("--border") gibt den Wert
//   so zurück, wie er dasteht: "color-mix(in srgb, #26302b 12%, ...)".
//   Damit kann THREE.Color nichts anfangen. Deshalb die Variable einem
//   Probe-Element als color zuweisen - dessen berechnetes color ist
//   ausgerechnet.
// - Was dabei herauskommt, ist je nach Browser rgb(...) oder
//   color(srgb ...). Statt das zu raten, lässt ein 1×1-Canvas den
//   Browser selbst malen; ausgelesen werden dann schlichte sRGB-Bytes.
function paletteFarbe(name, ersatz) {

    const probe = document.createElement("span");

    probe.style.cssText = `position:absolute;visibility:hidden;color:var(${name})`;
    document.body.appendChild(probe);

    const wert = getComputedStyle(probe).color;

    probe.remove();

    const flaeche = document.createElement("canvas");
    flaeche.width = 1;
    flaeche.height = 1;

    const stift = flaeche.getContext("2d", { willReadFrequently: true });

    if (!stift) {
        return new THREE.Color(ersatz);
    }

    stift.fillStyle = ersatz;
    stift.fillStyle = wert; // unverständlich? dann bleibt der Ersatz stehen
    stift.fillRect(0, 0, 1, 1);

    const [r, g, b] = stift.getImageData(0, 0, 1, 1).data;

    // Die Bytes sind sRGB; three.js rechnet intern linear.
    return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);

}

// sRGB -> linear, als Tabelle. Rhino speichert Farben als 0-255 pro
// Kanal, also in sRGB; der Loader reicht sie als v/255 weiter, und
// three.js hält das für lineare Werte. Mitteltöne kämen dadurch zu
// hell heraus - ein graues Mauerwerk erscheint fast weiss, und eine
// Punktwolke verliert ihre Farbe ins Milchige. Nur 256 verschiedene
// Werte sind möglich, deshalb eine Tabelle statt Math.pow je Punkt:
// bei einer Wolke mit Millionen Punkten macht das den Unterschied.
const SRGB_LINEAR = new Float32Array(256);

for (let i = 0; i < 256; i += 1) {
    const c = i / 255;
    SRGB_LINEAR[i] = c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}

function linearisieren(wert) {
    return SRGB_LINEAR[Math.min(255, Math.max(0, Math.round(wert * 255)))];
}

// Farben geradeziehen (siehe SRGB_LINEAR) und dem Standardmaterial
// des Lesers das Metallische nehmen: es kommt mit metalness 0.8, was
// ohne Umgebungsbild (und das hat eine 3dm-Datei selten) wie ein
// stumpfer Spiegel aussieht. Rhino selbst zeigt in "Schattiert" mattes
// Weiss - das ist auch hier die bessere Vorgabe. Objekte mit einem
// echten Rhino-Material behalten ihres.
//
// Materialien und Geometrien sind im Baum mehrfach verwendet (der
// Leser fasst gleiche zusammen) - deshalb jedes nur einmal anfassen,
// sonst würde zweimal umgerechnet.
function farbenRichten(objekt) {

    const erledigt = new Set();

    objekt.traverse(knoten => {

        const materialien = Array.isArray(knoten.material)
            ? knoten.material
            : (knoten.material ? [knoten.material] : []);

        materialien.forEach(material => {

            if (erledigt.has(material)) {
                return;
            }

            erledigt.add(material);

            material.color?.convertSRGBToLinear();
            material.emissive?.convertSRGBToLinear();
            material.specularColor?.convertSRGBToLinear();

            if (material.name === THREE.Loader.DEFAULT_MATERIAL_NAME) {
                material.metalness = 0.05;
                material.roughness = 0.75;
            }

            material.needsUpdate = true;

        });

        const farben = knoten.geometry?.getAttribute("color");

        if (!farben || erledigt.has(farben) || !(farben.array instanceof Float32Array)) {
            return;
        }

        erledigt.add(farben);

        const werte = farben.array;

        for (let i = 0; i < werte.length; i += 1) {
            werte[i] = linearisieren(werte[i]);
        }

        farben.needsUpdate = true;

    });

}

// Geometrien, Materialien und Texturen eines Teilbaums freigeben. Bei
// einer Punktwolke mit Millionen Punkten hängen daran etliche
// Megabyte Grafikspeicher - ohne das bliebe jedes einmal geöffnete
// Modell bis zum Neuladen der Seite liegen.
function verwerfen(objekt) {

    objekt.traverse(knoten => {

        knoten.geometry?.dispose();

        const materialien = Array.isArray(knoten.material)
            ? knoten.material
            : (knoten.material ? [knoten.material] : []);

        materialien.forEach(material => {

            Object.values(material).forEach(wert => {
                if (wert && wert.isTexture) {
                    wert.dispose();
                }
            });

            material.dispose();

        });

    });

}

/**
 * Baut einen Betrachter in das übergebene Element.
 *
 * Rückgabe: ein kleines Steuerpult (modellSetzen, leeren,
 * ansichtZuruecksetzen, punktgroesseSetzen, ebeneSetzen, vorschauBild,
 * zerstoeren).
 */
export function betrachterErzeugen(buehne) {

    const szene = new THREE.Scene();
    szene.background = paletteFarbe("--bg", "#f5f2ec");

    // preserveDrawingBuffer, damit sich aus dem Bild später ein
    // Vorschaubild für die Übersicht abgreifen lässt.
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    // Örtlich statt global schneiden: eine Ebene in
    // renderer.clippingPlanes gilt für alles in der Szene, also auch
    // für das Bodenraster - und ein halbes Raster nimmt genau die
    // Orientierung weg, die der Schnitt geben soll. So bekommen nur
    // die Materialien des Modells die Ebene zugewiesen.
    renderer.localClippingEnabled = true;
    buehne.appendChild(renderer.domElement);

    const kamera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    kamera.up.set(0, 0, 1); // Rhino-Welt: Z zeigt nach oben

    const steuerung = new OrbitControls(kamera, renderer.domElement);
    steuerung.enableDamping = true;
    steuerung.dampingFactor = 0.08;
    steuerung.screenSpacePanning = true;

    // Zum Mauszeiger zoomen statt zum Drehpunkt. Ohne das kommt man an
    // ein einzelnes Objekt am Rand nie heran: die Kamera fährt immer
    // nur auf die Mitte des Modells zu und bleibt dort stehen.
    steuerung.zoomToCursor = true;
    steuerung.zoomSpeed = 1.6;

    // Grundlicht aus der Szene, dazu eine Lampe, die an der Kamera
    // hängt. So ist alles beleuchtet, egal von welcher Seite man
    // schaut - bei einem Aufmass ohne gepflegte Materialien ist das
    // mehr wert als eine schöne Lichtstimmung.
    szene.add(new THREE.HemisphereLight(0xffffff, 0x9a958c, 1.0));
    szene.add(new THREE.AmbientLight(0xffffff, 0.2));

    // Schräg von links oben statt frontal: genau von vorn beleuchtet
    // sehen weisse Flächen alle gleich hell aus, und ein Modell ohne
    // Materialien verliert seine Kanten.
    const stirnlampe = new THREE.DirectionalLight(0xffffff, 1.3);
    stirnlampe.position.set(-0.45, 0.75, 0.5);
    kamera.add(stirnlampe);
    szene.add(kamera);

    // Zum Antippen einzelner Objekte (siehe objektBeiZeiger).
    const strahl = new THREE.Raycaster();
    const zeiger = new THREE.Vector2();

    // Was von Hand ausgeblendet wurde - getrennt von den Ebenen, damit
    // "wieder zeigen" nicht aus Versehen eine in Rhino ausgeblendete
    // Ebene einschaltet.
    const versteckt = new Set();

    // Rahmen um das ausgewählte Objekt. Ein eigener Helfer statt einer
    // Änderung am Material: der Leser fasst gleiche Materialien
    // zusammen, ein eingefärbtes Material würde also auch andere
    // Objekte einfärben.
    let auswahlrahmen = null;
    let ausgewaehltes = null;

    let gitter = null;
    let modell = null;
    let radius = 1;
    let kasten = null; // Masskasten des Modells, schon um die Mitte zentriert
    let mitte = new THREE.Vector3(); // worum das Modell verschoben wurde
    let schleife = 0;

    // Laufender Kameraflug (siehe ansichtSetzen) - null, wenn keiner läuft.
    let flug = null;

    // Die eine Schnittebene, die gerade gilt. three.js schneidet damit
    // alles in der Szene, Netze wie Punktwolken.
    const schnittEbene = new THREE.Plane();
    let schnitt = null; // { normale, ursprung, umgedreht }

    // --- Zeichnen ---

    function groesseAngepasst() {

        const breite = buehne.clientWidth || 1;
        const hoehe = buehne.clientHeight || 1;

        renderer.setSize(breite, hoehe, false);
        kamera.aspect = breite / hoehe;
        kamera.updateProjectionMatrix();

    }

    const beobachter = new ResizeObserver(groesseAngepasst);
    beobachter.observe(buehne);
    groesseAngepasst();

    // Nah- und Fernebene mit dem Abstand mitführen, statt sie einmal
    // fest zu setzen.
    //
    // Fest gesetzt muss man sich entscheiden: eine weit vorne liegende
    // Nahebene lässt einen nicht an ein Objekt heranfahren, eine sehr
    // nahe macht die Tiefenwerte grob, und dann flimmern Flächen
    // ineinander. Läuft sie mit, bleibt das Verhältnis Nah zu Fern
    // immer gutmütig - ein gewöhnlicher Tiefenpuffer genügt, und der
    // logarithmische (der die Tiefe im Fragment-Shader schreibt und
    // bei Punktwolken spürbar Bildrate kostet) wird nicht gebraucht.
    function tiefenbereichNachfuehren() {

        if (!modell) {
            return;
        }

        const abstand = kamera.position.distanceTo(steuerung.target);
        const nah = Math.max(abstand * 0.001, radius * 1e-6);
        const fern = abstand + radius * 4;

        // Nur bei merklicher Änderung neu rechnen - updateProjectionMatrix
        // in jedem Bild wäre Arbeit für nichts.
        if (Math.abs(kamera.near - nah) > nah * 0.2 || Math.abs(kamera.far - fern) > fern * 0.2) {
            kamera.near = nah;
            kamera.far = fern;
            kamera.updateProjectionMatrix();
        }

    }

    function zeichnen() {

        schleife = requestAnimationFrame(zeichnen);

        // Nichts zeichnen, wenn es niemand sieht: Tab im Hintergrund,
        // oder der Betrachter ist zu (dann hat die Bühne keine Breite,
        // weil die Seite ihn auf display:none stellt). Der Betrachter
        // bleibt zwischen zwei Modellen bestehen - ohne das hier liefe
        // er den Rest des Besuchs im Leerlauf weiter.
        if (document.hidden || !buehne.clientWidth) {
            return;
        }

        flugWeiterfuehren();
        steuerung.update();
        tiefenbereichNachfuehren();
        renderer.render(szene, kamera);

    }

    zeichnen();

    // --- Ansicht ---

    // Blickrichtung der Grundansicht: schräg von vorn oben, wie man
    // ein Haus auf einem Plan anschaut.
    const BLICK = new THREE.Vector3(0.9, -1, 0.65).normalize();

    // Kamera so weit weg stellen, dass das ganze Modell knapp ins Bild
    // passt - in der Breite wie in der Höhe.
    //
    // Nicht über die Umkugel rechnen: deren Halbmesser ist die halbe
    // Raumdiagonale, und bei einem flachen, breiten Gebäude ist die
    // deutlich grösser als das, was man tatsächlich sieht - das Modell
    // läge dann verloren in der Mitte. Stattdessen die acht Ecken des
    // Masskastens durchrechnen und je Ecke fragen, wie weit die Kamera
    // zurück muss, damit sie gerade noch ins Bild fällt.
    function abstandFuerKasten(senkrecht, waagrecht) {

        if (!kasten) {
            return Math.max(radius / Math.sin(senkrecht / 2), radius / Math.sin(waagrecht / 2)) * 1.1;
        }

        const vorne = BLICK.clone().negate();
        const rechts = new THREE.Vector3().crossVectors(vorne, kamera.up).normalize();
        const oben = new THREE.Vector3().crossVectors(rechts, vorne);

        const tanW = Math.tan(waagrecht / 2);
        const tanS = Math.tan(senkrecht / 2);

        let noetig = 0;

        for (let i = 0; i < 8; i += 1) {

            const ecke = new THREE.Vector3(
                i & 1 ? kasten.max.x : kasten.min.x,
                i & 2 ? kasten.max.y : kasten.min.y,
                i & 4 ? kasten.max.z : kasten.min.z
            );

            const tiefe = ecke.dot(vorne);

            noetig = Math.max(
                noetig,
                Math.abs(ecke.dot(rechts)) / tanW - tiefe,
                Math.abs(ecke.dot(oben)) / tanS - tiefe
            );

        }

        return Math.max(noetig, radius * 0.5) * 1.06;

    }

    function ansichtZuruecksetzen() {

        const senkrecht = (kamera.fov * Math.PI) / 180;
        const waagrecht = 2 * Math.atan(Math.tan(senkrecht / 2) * kamera.aspect);

        const abstand = abstandFuerKasten(senkrecht, waagrecht);

        const ort = BLICK.clone().multiplyScalar(abstand);

        kamera.fov = 45; // eine Ansicht kann ihn verstellt haben
        kamera.updateProjectionMatrix();

        // Beim ersten Mal (noch kein Modell im Bild) ohne Flug, sonst
        // sähe man das Modell von weit weg hereinfahren.
        if (modell && kamera.position.lengthSq() > 0) {
            flugStarten(ort, new THREE.Vector3(0, 0, 0));
            return;
        }

        kamera.position.copy(ort);
        kamera.up.set(0, 0, 1);
        steuerung.target.set(0, 0, 0);
        steuerung.update();

    }

    // --- Modell ---

    function leeren() {

        // Zuerst die Ebene von den Materialien lösen - gleich sind sie
        // weggeräumt.
        schnittSetzen(null);

        if (gitter) {
            szene.remove(gitter);
            gitter.geometry.dispose();
            gitter.material.dispose();
            gitter = null;
        }

        if (modell) {
            szene.remove(modell);
            verwerfen(modell);
            modell = null;
        }

        kasten = null;
        mitte.set(0, 0, 0);
        flug = null;
        schnitt = null;
        versteckt.clear();
        auswahlAufheben();

    }

    // Bodenraster unter dem Modell. GridHelper liegt von Haus aus in
    // der XZ-Ebene; in einer Z-oben-Welt muss es aufgestellt werden.
    function gitterBauen(groesse, tiefe) {

        const weite = Math.max(groesse.x, groesse.y) * 1.6 || 1;

        gitter = new THREE.GridHelper(
            weite,
            20,
            paletteFarbe("--text-leise", "#8b918c"),
            paletteFarbe("--border", "#dcdbd5")
        );

        gitter.material.transparent = true;
        gitter.material.opacity = 0.5;
        gitter.rotation.x = Math.PI / 2;
        gitter.position.z = tiefe;

        szene.add(gitter);

    }

    /**
     * Hängt ein geladenes Modell in die Szene, zentriert es und richtet
     * die Kamera darauf aus. Gibt zurück, was in der Datei steckt -
     * Objektzahl, Punkte, Dreiecke, Ebenen und die Masse.
     */
    function modellSetzen(objekt) {

        leeren();
        farbenRichten(objekt);

        const gemessen = new THREE.Box3().setFromObject(objekt);

        if (gemessen.isEmpty()) {
            szene.add(objekt);
            modell = objekt;
            radius = 1;
            kasten = null;
            mitte.set(0, 0, 0);
            ansichtZuruecksetzen();
            return { leer: true, objekte: 0, punkte: 0, dreiecke: 0, kurven: 0, ebenen: [], groesse: null };
        }

        gemessen.getCenter(mitte);
        const groesse = gemessen.getSize(new THREE.Vector3());

        // Um die Mitte verschieben statt die Kamera weit hinauszusetzen.
        objekt.position.sub(mitte);

        szene.add(objekt);
        modell = objekt;
        radius = Math.max(groesse.length() / 2, 1e-3);

        // Nicht ins Objekt hineinfahren, aber nah genug für Details.
        steuerung.minDistance = radius / 2000;
        steuerung.maxDistance = radius * 40;

        // Derselbe Kasten, nur schon um die Mitte verschoben - genau so
        // steht das Modell jetzt in der Szene.
        kasten = gemessen.clone().translate(mitte.clone().negate());

        gitterBauen(groesse, -groesse.z / 2);
        ansichtZuruecksetzen();

        return { ...zaehlen(objekt), groesse, leer: false };

    }

    // Was in der Datei steckt - und welche Ebenen überhaupt Objekte
    // haben. Nur solche landen später in der Ebenenliste; eine
    // Rhino-Datei bringt oft Dutzende leerer Ebenen mit.
    function zaehlen(objekt) {

        const ebenenDaten = objekt.userData.layers || [];
        const proEbene = new Map();

        let objekte = 0;
        let punkte = 0;
        let dreiecke = 0;
        let kurven = 0;

        objekt.traverse(knoten => {

            if (!knoten.isMesh && !knoten.isPoints && !knoten.isLine) {
                return;
            }

            objekte += 1;

            const anzahl = knoten.geometry?.getAttribute("position")?.count || 0;

            if (knoten.isPoints) {
                punkte += anzahl;
            } else if (knoten.isLine) {
                kurven += 1;
            } else {
                const index = knoten.geometry?.getIndex();
                dreiecke += (index ? index.count : anzahl) / 3;
            }

            const nummer = knoten.userData?.attributes?.layerIndex;

            if (typeof nummer === "number") {

                if (!proEbene.has(nummer)) {
                    proEbene.set(nummer, []);
                }

                proEbene.get(nummer).push(knoten);

            }

        });

        const ebenen = [...proEbene.entries()]
            .map(([nummer, knoten]) => ({
                nummer,
                name: ebenenDaten[nummer]?.fullPath || ebenenDaten[nummer]?.name || `Ebene ${nummer + 1}`,
                anzahl: knoten.length,
                // In Rhino ausgeblendete Ebenen kommen schon unsichtbar
                // an - der Haken soll das zeigen, nicht überschreiben.
                sichtbar: knoten.some(k => k.visible),
                knoten
            }))
            .sort((a, b) => a.name.localeCompare(b.name, "de"));

        return { objekte, punkte, dreiecke: Math.round(dreiecke), kurven, ebenen };

    }

    // Punktgrösse gilt in Bildpunkten (der Loader stellt die Punkte auf
    // sizeAttenuation: false) - bei einem Aufmass ist das angenehmer als
    // Punkte, die beim Zoomen anschwellen.
    function punktgroesseSetzen(groesse) {

        if (!modell) {
            return;
        }

        const materialien = new Set();

        modell.traverse(knoten => {
            if (knoten.isPoints && knoten.material) {
                materialien.add(knoten.material);
            }
        });

        materialien.forEach(material => {
            material.size = groesse;
            material.needsUpdate = true;
        });

    }

    function ebeneSetzen(ebene, sichtbar) {
        ebene.knoten.forEach(knoten => { knoten.visible = sichtbar; });
    }

    /**
     * Das aktuelle Bild als JPEG - wird als Vorschau neben dem Modell
     * auf der Nextcloud abgelegt, damit die Übersicht nicht aus lauter
     * gleichen Platzhaltern besteht.
     */
    // Das aktuelle Bild auf eine kleine Leinwand bringen, mittig
    // zugeschnitten statt verzerrt.
    function leinwandAusschnitt(breite, hoehe) {

        const quelle = renderer.domElement;

        if (!quelle.width || !quelle.height) {
            return null;
        }

        const ziel = document.createElement("canvas");
        ziel.width = breite;
        ziel.height = hoehe;

        const stift = ziel.getContext("2d");

        if (!stift) {
            return null;
        }

        const faktor = Math.max(breite / quelle.width, hoehe / quelle.height);
        const w = quelle.width * faktor;
        const h = quelle.height * faktor;

        stift.drawImage(quelle, (breite - w) / 2, (hoehe - h) / 2, w, h);

        return ziel;

    }

    function vorschauBild(breite = 640, hoehe = 400) {

        renderer.render(szene, kamera);

        const ziel = leinwandAusschnitt(breite, hoehe);

        return ziel
            ? new Promise(fertig => ziel.toBlob(fertig, "image/jpeg", 0.82))
            : Promise.resolve(null);

    }

    /**
     * Ein kleines Bild, wie das Modell aus einer gespeicherten Ansicht
     * aussieht - für die Kacheln am rechten Rand.
     *
     * Die Kamera wird dafür kurz dorthin gestellt, einmal gezeichnet
     * und danach genau dort wieder abgesetzt, wo sie stand. Weil alles
     * innerhalb eines Aufrufs passiert, sieht niemand etwas davon.
     */
    function ansichtsBild(ansicht, breite = 128, hoehe = 88) {

        const altOrt = kamera.position.clone();
        const altZiel = steuerung.target.clone();
        const altNah = kamera.near;
        const altFern = kamera.far;
        const altWinkel = kamera.fov;
        const altSeiten = kamera.aspect;

        try {

            const ziel = new THREE.Vector3(ansicht.ziel.x, ansicht.ziel.y, ansicht.ziel.z).sub(mitte);
            const ort = new THREE.Vector3(ansicht.kamera.x, ansicht.kamera.y, ansicht.kamera.z).sub(mitte);
            const abstand = ort.distanceTo(ziel) + radius;

            kamera.position.copy(ort);
            steuerung.target.copy(ziel);
            kamera.near = Math.max(abstand * 0.001, radius * 1e-6);
            kamera.far = abstand + radius * 4;
            kamera.aspect = breite / hoehe;

            if (ansicht.blickwinkel) {
                kamera.fov = ansicht.blickwinkel;
            }

            kamera.lookAt(ziel);
            kamera.updateProjectionMatrix();
            renderer.render(szene, kamera);

            const leinwand = leinwandAusschnitt(breite, hoehe);

            return leinwand ? leinwand.toDataURL("image/jpeg", 0.75) : null;

        } finally {

            kamera.position.copy(altOrt);
            steuerung.target.copy(altZiel);
            kamera.near = altNah;
            kamera.far = altFern;
            kamera.fov = altWinkel;
            kamera.aspect = altSeiten;
            kamera.lookAt(altZiel);
            kamera.updateProjectionMatrix();

        }

    }

    // Dasselbe für die Grundansicht ("Gesamt").
    function gesamtBild(breite = 128, hoehe = 88) {

        if (!kasten) {
            return null;
        }

        const senkrecht = (45 * Math.PI) / 180;
        const waagrecht = 2 * Math.atan(Math.tan(senkrecht / 2) * (breite / hoehe));
        const abstand = abstandFuerKasten(senkrecht, waagrecht);
        const ort = BLICK.clone().multiplyScalar(abstand);

        return ansichtsBild({
            kamera: { x: ort.x + mitte.x, y: ort.y + mitte.y, z: ort.z + mitte.z },
            ziel: { x: mitte.x, y: mitte.y, z: mitte.z },
            blickwinkel: 45
        }, breite, hoehe);

    }


    // --- Schnitt ---
    //
    // Eine Ebene, an der alles weggeschnitten wird, was auf der einen
    // Seite liegt. three.js behält die Seite, in die die Normale zeigt
    // (normale · Punkt + Abstand >= 0); Rhino denkt umgekehrt, deshalb
    // wird die Normale beim Übernehmen gedreht. Wem die falsche Hälfte
    // verschwindet, dem hilft "andere Seite" (umgedreht).
    //
    // ursprung/normale kommen in Modellkoordinaten aus der Datei; das
    // Modell steht aber um seine Mitte verschoben in der Szene, also
    // muss der Ursprung dieselbe Verschiebung mitmachen.

    function schnittSetzen(angabe) {

        schnitt = angabe;

        if (angabe) {
            schnittNachfuehren(angabe.versatz || 0);
        }

        // Die Zahl der Ebenen steht im Shader - sie zu ändern verlangt
        // ein needsUpdate. Die Ebene bloss zu verschieben nicht, darum
        // fasst schnittNachfuehren() die Materialien nicht an.
        const ebenen = angabe ? [schnittEbene] : [];

        modellMaterialien().forEach(material => {
            material.clippingPlanes = ebenen;
            material.needsUpdate = true;
        });

    }

    // Alle Materialien des Modells, jedes einmal (der Leser fasst
    // gleiche Materialien zusammen, sie kommen also mehrfach vor).
    function modellMaterialien() {

        const gefunden = new Set();

        modell?.traverse(knoten => {

            const liste = Array.isArray(knoten.material)
                ? knoten.material
                : (knoten.material ? [knoten.material] : []);

            liste.forEach(material => gefunden.add(material));

        });

        return gefunden;

    }

    // Die Ebene liegt genau dort, wo sie in der Rhino-Datei steht -
    // nur um dieselbe Strecke verschoben wie das Modell selbst, das ja
    // um seine Mitte zum Ursprung gerückt wurde.
    function schnittNachfuehren(versatz = 0) {

        if (!schnitt) {
            return;
        }

        // Rhino behält die Seite, in die die Normale der Schnittebene
        // zeigt - an einer echten Datei nachgemessen. three.js behält
        // ebenfalls die Seite der Normalen, also wird sie unverändert
        // übernommen; "andere Seite" dreht sie.
        const richtung = new THREE.Vector3(schnitt.normale.x, schnitt.normale.y, schnitt.normale.z)
            .normalize()
            .multiplyScalar(schnitt.umgedreht ? -1 : 1);

        const punkt = new THREE.Vector3(schnitt.ursprung.x, schnitt.ursprung.y, schnitt.ursprung.z)
            .sub(mitte);

        schnittEbene.setFromNormalAndCoplanarPoint(richtung, punkt);

        // Verschieben entlang der Normalen. Die Richtung ist oben
        // schon gedreht, wenn "andere Seite" gilt - der Regler soll
        // aber in beiden Fällen gleich herum laufen.
        schnittEbene.constant -= versatz * (schnitt.umgedreht ? -1 : 1);

    }

    // --- Gespeicherte Ansicht anfliegen ---
    //
    // Nicht springen, sondern hinfahren: sonst weiss nach dem Klick
    // niemand, wo er gelandet ist.

    const FLUGDAUER = 700; // ms

    // Die Z-Achse bleibt immer oben. Rhino speichert in einer Ansicht
    // auch ihre eigene Oben-Richtung, und die ist bei einer gekippten
    // Ansicht nicht senkrecht - übernähme man sie, stünde der Boden
    // danach schief und das Verschieben führe in unerwartete
    // Richtungen. Der Blickpunkt wird übernommen, die Kippung nicht.
    function ansichtSetzen(ansicht) {

        const ziel = new THREE.Vector3(ansicht.ziel.x, ansicht.ziel.y, ansicht.ziel.z).sub(mitte);
        const ort = new THREE.Vector3(ansicht.kamera.x, ansicht.kamera.y, ansicht.kamera.z).sub(mitte);

        // Nah- und Fernebene so weit stellen, dass das Modell von dort
        // aus ganz im Bild bleibt.
        if (ansicht.blickwinkel) {
            kamera.fov = ansicht.blickwinkel;
        }

        kamera.updateProjectionMatrix();

        flugStarten(ort, ziel);

    }

    function flugStarten(ort, ziel) {

        flug = {
            vonOrt: kamera.position.clone(),
            nachOrt: ort,
            vonZiel: steuerung.target.clone(),
            nachZiel: ziel,
            start: performance.now()
        };

    }

    function flugWeiterfuehren() {

        if (!flug) {
            return;
        }

        const anteil = Math.min((performance.now() - flug.start) / FLUGDAUER, 1);

        // Weich anfahren und weich ankommen.
        const weich = anteil < 0.5
            ? 2 * anteil * anteil
            : 1 - Math.pow(-2 * anteil + 2, 2) / 2;

        kamera.position.lerpVectors(flug.vonOrt, flug.nachOrt, weich);
        steuerung.target.lerpVectors(flug.vonZiel, flug.nachZiel, weich);

        if (anteil >= 1) {
            flug = null;
        }

    }



    // --- Auswahl ---
    //
    // Ein Klick wählt ein Objekt aus: ein Rahmen zeigt, was getroffen
    // wurde, und der Dreh- und Zoompunkt wandert dorthin. Letzteres
    // ist nicht Zierde - OrbitControls nähert sich dem Drehpunkt in
    // immer kleineren Schritten, und wenn der irgendwo in der Mitte
    // des Modells liegt, kommt man an ein Objekt am Rand mit dem Rad
    // praktisch nicht mehr heran.

    function auswaehlen(knoten, punkt) {

        auswahlAufheben();

        if (!knoten) {
            return;
        }

        ausgewaehltes = knoten;

        auswahlrahmen = new THREE.BoxHelper(knoten, paletteFarbe("--text", "#26302b"));
        auswahlrahmen.material.depthTest = false;
        auswahlrahmen.material.transparent = true;
        auswahlrahmen.material.opacity = 0.9;
        auswahlrahmen.renderOrder = 1;
        szene.add(auswahlrahmen);

        if (punkt) {
            drehpunktSetzen(punkt);
        }

    }

    function auswahlAufheben() {

        ausgewaehltes = null;

        if (!auswahlrahmen) {
            return;
        }

        szene.remove(auswahlrahmen);
        auswahlrahmen.geometry.dispose();
        auswahlrahmen.material.dispose();
        auswahlrahmen = null;

    }

    // Den Drehpunkt auf einen Punkt legen und die Kamera so
    // mitnehmen, dass Blickrichtung und Abstand bleiben - der
    // angeklickte Ort rückt dabei in die Mitte.
    function drehpunktSetzen(punkt) {

        const abstand = kamera.position.distanceTo(steuerung.target);
        const richtung = kamera.position.clone().sub(steuerung.target).normalize();

        flugStarten(punkt.clone().add(richtung.multiplyScalar(abstand)), punkt.clone());

    }

    // --- Wie weit sich ein Schnitt verschieben lässt ---
    //
    // So weit, wie das Modell in Richtung der Normalen reicht. Damit
    // spannt ein Regler genau über das Modell und nicht ins Leere.
    // Null ist dabei immer die Lage, die in der Datei steht.

    function schnittBereich(angabe) {

        if (!kasten) {
            return { von: -radius, bis: radius };
        }

        const richtung = new THREE.Vector3(angabe.normale.x, angabe.normale.y, angabe.normale.z).normalize();
        const punkt = new THREE.Vector3(angabe.ursprung.x, angabe.ursprung.y, angabe.ursprung.z).sub(mitte);
        const amUrsprung = richtung.dot(punkt);

        let kleinste = Infinity;
        let groesste = -Infinity;

        for (let i = 0; i < 8; i += 1) {

            const ecke = new THREE.Vector3(
                i & 1 ? kasten.max.x : kasten.min.x,
                i & 2 ? kasten.max.y : kasten.min.y,
                i & 4 ? kasten.max.z : kasten.min.z
            );

            const wert = richtung.dot(ecke) - amUrsprung;

            kleinste = Math.min(kleinste, wert);
            groesste = Math.max(groesste, wert);

        }

        return { von: kleinste, bis: groesste };

    }

    // --- Einzelne Objekte anfassen ---
    //
    // Welches Objekt liegt an dieser Stelle des Bildes? Gesucht wird
    // nur, was man auch sieht - Ausgeblendetes und das Bodenraster
    // bleiben aussen vor.

    function objektBeiZeiger(x, y) {

        if (!modell) {
            return null;
        }

        const feld = renderer.domElement.getBoundingClientRect();

        zeiger.x = ((x - feld.left) / feld.width) * 2 - 1;
        zeiger.y = -((y - feld.top) / feld.height) * 2 + 1;

        strahl.setFromCamera(zeiger, kamera);

        // Linien haben keine Fläche: ohne Toleranz trifft man sie nie.
        // Sie richtet sich nach der Modellgrösse, damit sie bei einem
        // Haus wie bei einem Bauteil passt.
        strahl.params.Line.threshold = radius / 150;

        const treffer = strahl.intersectObject(modell, true);

        for (const t of treffer) {

            if (!t.object.visible) {
                continue;
            }

            // Punktwolken bleiben aussen vor. Eine Aufnahme liegt über
            // dem ganzen Modell, und irgendein Punkt von ihr ist fast
            // immer der vorderste Treffer - man käme an die Geometrie
            // dahinter gar nicht mehr heran. Ausblenden lässt sie sich
            // weiterhin über ihre Ebene (Knopf "Ebenen" oben).
            if (t.object.isPoints) {
                continue;
            }

            // Was der Schnitt weggenommen hat, ist nicht wirklich da -
            // sonst träfe man durch die Schnittfläche hindurch.
            if (schnitt && schnittEbene.distanceToPoint(t.point) < 0) {
                continue;
            }

            return {
                objekt: t.object,
                punkt: t.point.clone(), // für den Drehpunkt
                name: t.object.name
                    || t.object.userData?.attributes?.name
                    || beschreibung(t.object)
            };

        }

        return null;

    }

    function beschreibung(knoten) {

        if (knoten.isPoints) {
            return "Punktwolke";
        }

        if (knoten.isLine) {
            return "Linie";
        }

        return "Objekt";

    }

    function objektVerstecken(knoten) {

        if (!knoten) {
            return;
        }

        knoten.visible = false;
        versteckt.add(knoten);

        if (knoten === ausgewaehltes) {
            auswahlAufheben();
        }

    }

    // Alles ausser dem Angetippten ausblenden - praktisch, um ein
    // Bauteil aus einem vollen Modell herauszuschälen.
    function nurDiesesZeigen(knoten) {

        if (!modell || !knoten) {
            return;
        }

        modell.traverse(anderer => {

            if (!anderer.isMesh && !anderer.isPoints && !anderer.isLine) {
                return;
            }

            if (anderer !== knoten && anderer.visible) {
                anderer.visible = false;
                versteckt.add(anderer);
            }

        });

    }

    function wiederZeigen() {

        versteckt.forEach(knoten => { knoten.visible = true; });
        versteckt.clear();

    }

    function anzahlVersteckt() {
        return versteckt.size;
    }

    function zerstoeren() {

        cancelAnimationFrame(schleife);
        beobachter.disconnect();
        leeren();
        steuerung.dispose();
        renderer.dispose();
        renderer.domElement.remove();

    }

    return {
        modellSetzen,
        leeren,
        ansichtZuruecksetzen,
        ansichtSetzen,
        punktgroesseSetzen,
        ebeneSetzen,
        schnittSetzen,
        schnittNachfuehren,
        schnittBereich,
        auswaehlen,
        auswahlAufheben,
        objektBeiZeiger,
        objektVerstecken,
        nurDiesesZeigen,
        wiederZeigen,
        anzahlVersteckt,
        ansichtsBild,
        gesamtBild,
        vorschauBild,
        groesseAngepasst,
        zerstoeren
    };

}
