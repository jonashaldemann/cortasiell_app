/**
 * CORS-Proxy der Cortasiell-App (Cloudflare Worker).
 *
 * Der Browser darf Nextcloud nicht direkt fragen: WebDAV schickt keine
 * CORS-Kopfzeilen, also lehnt die Gleiche-Quelle-Regel jede Antwort ab.
 * Dieser Worker steht dazwischen, reicht die Anfrage samt
 * Authorization-Kopf durch und ergänzt die fehlenden Kopfzeilen.
 *
 * Warum ein eigener statt des zeit-proxy der buero-app:
 *
 * - Er lag in einem anderen Repo als die App, die ihn braucht. Jetzt
 *   steht er neben ihr und wird mit ihr versioniert.
 * - Er sammelte die Antwort erst vollständig ein. Ein Worker hat bei
 *   Cloudflare 128 MB Arbeitsspeicher; ein 132-MB-Modell sprengte das,
 *   Cloudflare beendete den Worker, und weil dessen 500er-Seite keine
 *   CORS-Kopfzeilen trägt, kam im Browser nur "NetworkError" an.
 *   Hier fliesst der Körper als Strom hindurch (siehe antwort.body) -
 *   die Dateigrösse spielt damit keine Rolle mehr.
 * - Änderungen hier können die buero-app nicht mehr stören.
 *
 * Ausrollen (einmalig, siehe wrangler.toml):
 *
 *     cd werkzeuge/worker
 *     npx wrangler login
 *     npx wrangler deploy
 *
 * Danach die Adresse, die wrangler nennt, in shared/speicher.js als
 * PROXY_PRODUKTIV eintragen.
 */

const NEXTCLOUD = "https://231121p3noy7vr3b2no.nextcloud.hosting.zone";

// Von wo die App kommt. Alles andere wird abgewiesen - der Worker soll
// kein offenes Relais für fremde Seiten sein.
const HERKUENFTE = ["https://jonashaldemann.github.io"];

const METHODEN = "GET, HEAD, PUT, MKCOL, PROPFIND, DELETE, OPTIONS";

// Nur der WebDAV-Weg der Freigabe (und der eines angemeldeten Kontos,
// falls die App je auf ZUGANGSART "benutzer" umgestellt wird). Ohne
// diese Schranke liesse sich über den Worker jede Adresse dieser
// Nextcloud abrufen.
const ERLAUBTE_PFADE = ["public.php/dav/", "remote.php/dav/"];

// Was zu Nextcloud weitergereicht wird. Alles Übrige (Host, Origin,
// Referer, Cookies) bleibt bewusst liegen.
const HIN = ["authorization", "content-type", "depth", "destination", "overwrite", "range"];

// Was zurück zum Browser darf. Content-Length und Content-Range
// braucht die Fortschrittsanzeige beim Laden eines Modells.
const ZURUECK = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

function kopfzeilen(herkunft) {

    return {
        "Access-Control-Allow-Origin": herkunft || HERKUENFTE[0],
        "Access-Control-Allow-Methods": METHODEN,
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Depth, Destination, Overwrite, Range",
        // Ohne das sieht die Seite die Länge nicht, auch wenn sie
        // mitgeschickt wird - und die Prozentanzeige bliebe stumm.
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
        "Access-Control-Max-Age": "3600",
        "Cache-Control": "no-store"
    };

}

function antwortMitCors(koerper, status, herkunft, zusatz = {}) {
    return new Response(koerper, { status, headers: { ...kopfzeilen(herkunft), ...zusatz } });
}

export default {

    async fetch(anfrage) {

        const herkunft = anfrage.headers.get("Origin");
        const erlaubt = !herkunft || HERKUENFTE.includes(herkunft) ? herkunft : null;

        if (herkunft && !erlaubt) {
            // Ohne CORS-Kopfzeile - genau das ist hier die Aussage.
            return new Response("Diese Herkunft ist nicht vorgesehen.", { status: 403 });
        }

        if (anfrage.method === "OPTIONS") {
            return antwortMitCors(null, 204, erlaubt);
        }

        // Der ganze Rumpf in try/catch: eine Fehlerantwort MIT
        // CORS-Kopfzeilen ist im Browser lesbar, Cloudflares eigene
        // 500er-Seite nicht - dort bleibt nur ein nacktes
        // "NetworkError", mit dem niemand etwas anfangen kann.
        try {

            const pfad = new URL(anfrage.url).searchParams.get("path") || "";

            if (!pfad) {
                return antwortMitCors("Parameter 'path' fehlt", 400, erlaubt);
            }

            if (!ERLAUBTE_PFADE.some(anfang => pfad.startsWith(anfang))) {
                return antwortMitCors(`Nur ${ERLAUBTE_PFADE.join(" und ")} sind erlaubt`, 403, erlaubt);
            }

            const kopf = new Headers();

            for (const name of HIN) {
                const wert = anfrage.headers.get(name);
                if (wert !== null) {
                    kopf.set(name, wert);
                }
            }

            // Ohne browserartigen User-Agent stufen manche
            // Hosting-Firewalls die Anfrage als Bot ein und blocken sie.
            kopf.set("User-Agent",
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                + "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36");
            kopf.set("Accept", "*/*");

            const ohneKoerper = anfrage.method === "GET" || anfrage.method === "HEAD";

            const antwort = await fetch(`${NEXTCLOUD}/${pfad.replace(/^\/+/, "")}`, {
                method: anfrage.method,
                headers: kopf,
                body: ohneKoerper ? undefined : anfrage.body
            });

            const zurueck = kopfzeilen(erlaubt);

            for (const name of ZURUECK) {
                const wert = antwort.headers.get(name);
                if (wert !== null) {
                    zurueck[name] = wert;
                }
            }

            // antwort.body ist ein Strom. Ihn weiterzureichen statt ihn
            // einzusammeln ist der ganze Trick: der Worker hält nie
            // mehr als ein paar Pakete im Speicher, und eine Datei darf
            // beliebig gross sein.
            return new Response(antwort.body, { status: antwort.status, headers: zurueck });

        } catch (fehler) {

            return antwortMitCors(`Proxy-Fehler: ${fehler}`, 502, erlaubt);

        }

    }

};
