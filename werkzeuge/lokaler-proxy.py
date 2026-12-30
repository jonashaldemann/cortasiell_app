#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CORS-Proxy für die lokale Entwicklung.

Macht dasselbe wie der Cloudflare-Worker der buero-app (siehe dort
worker.js), erlaubt aber localhost als Herkunft. Damit lässt sich die
App lokal gegen die echte Nextcloud testen, ohne den produktiven Worker
anzufassen.

    python3 werkzeuge/lokaler-proxy.py

Danach läuft der Proxy auf http://localhost:8787 und shared/speicher.js
benutzt ihn automatisch, sobald die Seite über localhost geöffnet wird.

Zum Testen vom Telefon aus muss der Proxy auch im Heimnetz erreichbar
sein - dafür die Adresse mitgeben:

    python3 werkzeuge/lokaler-proxy.py 0.0.0.0

Das macht den Proxy für alle Geräte im selben Netz nutzbar; sie könnten
ihn dann ebenfalls verwenden, um die Nextcloud zu erreichen. Im eigenen
WLAN ist das in Ordnung, in fremden Netzen besser nicht.

Der Proxy speichert nichts und kennt keine Zugangsdaten - er reicht die
Anfrage samt Authorization-Kopf unverändert an Nextcloud durch.
"""

import http.server
import os
import socketserver
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request

PORT = 8787
NEXTCLOUD = "https://231121p3noy7vr3b2no.nextcloud.hosting.zone"

METHODEN = ["GET", "POST", "PUT", "MKCOL", "PROPFIND", "DELETE", "OPTIONS"]

# Zeitlimit fuer die Verbindung zu Nextcloud. Es gilt pro Socket-
# Operation, und das Hochladen eines Koerpers ist EINE davon: urllib
# schiebt ihn mit sendall() hinaus, und das muss innerhalb des Limits
# fertig werden. 30 Sekunden fix hiessen deshalb, dass ein 90-MB-Modell
# nur mit 25 Mbit/s Upload durchkaeme - darunter brach es mit "The write
# operation timed out" ab, und die App bekam ein nichtssagendes 502.
#
# Deshalb waechst das Limit mit der Dateigroesse: Grundstock plus eine
# sehr langsam gerechnete Leitung. Lieber lange warten als abbrechen -
# das hier ist ein Entwicklungswerkzeug, keine Produktionsstrecke.
ZEITLIMIT_GRUND = 60          # Sekunden, auch fuer kleine Anfragen
ZEITLIMIT_PRO_MB = 12         # Sekunden je Megabyte Koerper (~0.7 Mbit/s)
ZEITLIMIT_HOECHSTENS = 1800   # Sekunden, damit nichts ewig haengt


def zeitlimit(laenge):
    return min(ZEITLIMIT_GRUND + (laenge / 1048576) * ZEITLIMIT_PRO_MB, ZEITLIMIT_HOECHSTENS)


# Wurzelzertifikate, die auf dem Rechner sowieso liegen. Reihenfolge
# wie in drive-zu-nextcloud.py - beide Werkzeuge sollen sich gleich
# verhalten.
CA_KANDIDATEN = [
    "/etc/ssl/cert.pem",                           # macOS und viele Linux
    "/opt/homebrew/etc/ca-certificates/cert.pem",  # Homebrew (Apple Silicon)
    "/usr/local/etc/ca-certificates/cert.pem",     # Homebrew (Intel)
    "/etc/pki/tls/certs/ca-bundle.crt",            # Fedora, RHEL
]


def ssl_kontext():
    """Zertifikate für die HTTPS-Verbindung zu Nextcloud.

    Das Python von python.org bringt auf dem Mac keine Wurzelzertifikate
    mit - es benutzt nicht den Schlüsselbund des Systems, sondern will,
    dass man nach der Installation einmal "Install Certificates.command"
    ausführt. Ohne das scheitert jede HTTPS-Verbindung mit
    CERTIFICATE_VERIFY_FAILED. Statt das zu verlangen, nehmen wir eine
    Sammlung, die ohnehin auf dem Rechner liegt: certifi, wenn es da
    ist, sonst die des Systems.
    """

    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where()), "certifi"
    except ImportError:
        pass

    for pfad in CA_KANDIDATEN:
        if os.path.isfile(pfad):
            return ssl.create_default_context(cafile=pfad), pfad

    return ssl.create_default_context(), "Python-Standard"

# Kopfzeilen, die weitergereicht werden - alles andere (Host, Origin,
# Referer ...) wird bewusst weggelassen.
DURCHREICHEN = {"authorization", "content-type", "depth", "ocs-apirequest",
                "range", "destination", "overwrite"}


class Proxy(http.server.BaseHTTPRequestHandler):

    protocol_version = "HTTP/1.1"

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin", "*"))
        self.send_header("Access-Control-Allow-Methods", ", ".join(METHODEN))
        self.send_header("Access-Control-Allow-Headers",
                         "Authorization, Content-Type, Depth, Destination, Overwrite, Range, OCS-APIRequest")
        self.send_header("Access-Control-Expose-Headers",
                         "Content-Length, Content-Range, Accept-Ranges")
        self.send_header("Access-Control-Max-Age", "3600")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def weiterleiten(self):

        anfrage = urllib.parse.urlparse(self.path)
        parameter = urllib.parse.parse_qs(anfrage.query)
        pfad = (parameter.get("path") or [""])[0]

        if not pfad:
            self.antwort(400, b"Parameter 'path' fehlt")
            return

        ziel = f"{NEXTCLOUD}/{pfad.lstrip('/')}"

        laenge = int(self.headers.get("Content-Length") or 0)
        koerper = self.rfile.read(laenge) if laenge else None

        kopf = {k: v for k, v in self.headers.items() if k.lower() in DURCHREICHEN}

        # Ohne browserartigen User-Agent stufen manche Hosting-Firewalls
        # die Anfrage als Bot ein und blocken sie (gleiche Erfahrung wie
        # im Cloudflare-Worker der buero-app).
        kopf["User-Agent"] = (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
        )
        kopf["Accept"] = "*/*"

        req = urllib.request.Request(ziel, data=koerper, method=self.command, headers=kopf)

        grenze = zeitlimit(laenge)

        if laenge > 1048576:
            print(f"  {laenge / 1048576:.1f} MB, Zeitlimit {grenze:.0f}s", flush=True)

        # Ein zweiter Versuch bei Netzfehlern: DNS- und
        # Verbindungsaussetzer sind beim Entwickeln häufig und sonst
        # unnötig verwirrend. Nicht aber, wenn ein grosser Koerper
        # mitging - dann schoebe die Wiederholung dieselben 90 MB ein
        # zweites Mal hinaus und verdoppelte bloss die Wartezeit, bevor
        # es doch scheitert.
        versuche = (1,) if laenge > 1048576 else (1, 2)

        try:
            for versuch in versuche:
                try:
                    with urllib.request.urlopen(req, timeout=grenze, context=KONTEXT) as res:
                        self.durchreichen(res)
                    return
                except urllib.error.HTTPError:
                    raise
                except urllib.error.URLError as fehler:
                    if versuch == versuche[-1]:
                        raise
                    print(f"  nochmal nach {type(fehler).__name__}: {fehler}", flush=True)
                    time.sleep(0.7)
        except urllib.error.HTTPError as fehler:
            self.antwort(fehler.code, fehler.read(), fehler.headers.get("Content-Type"))
        except Exception as fehler:
            # Typ mitgeben - "timed out" und "Name or service not known"
            # brauchen ganz verschiedene Gegenmassnahmen.
            text = f"{type(fehler).__name__}: {fehler}"

            if "timed out" in str(fehler):
                text += (f" | Zeitlimit war {zeitlimit(laenge):.0f}s fuer"
                         f" {laenge / 1048576:.1f} MB. Bei sehr langsamem Upload"
                         f" ZEITLIMIT_PRO_MB in diesem Werkzeug erhoehen.")

            if "CERTIFICATE_VERIFY_FAILED" in str(fehler):
                text += (" | Diesem Python fehlen die Wurzelzertifikate."
                         " Einmal \"Install Certificates.command\" im"
                         " Python-Ordner unter /Applications ausführen.")
            print("  FEHLER", text, flush=True)
            self.antwort(502, text.encode("utf-8"))

    # Die Antwort stückweise weitergeben, statt sie erst ganz
    # einzulesen. Beim 3D-Betrachter geht es um Dateien von über
    # hundert Megabyte - die muessen nicht durch den Arbeitsspeicher
    # dieses Werkzeugs wandern. Der Cloudflare-Worker
    # (werkzeuge/worker/worker.js) macht es genauso; lokal und
    # produktiv sollen sich nicht unterschiedlich verhalten.
    WEITERGEBEN = ("Content-Type", "Content-Length", "Content-Range",
                   "Accept-Ranges", "ETag", "Last-Modified")

    def durchreichen(self, res):

        kurz = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("path", [""])[0]

        self.send_response(res.status)
        self.cors()

        for name in self.WEITERGEBEN:
            wert = res.headers.get(name)
            if wert:
                self.send_header(name, wert)

        # Ohne bekannte Länge weiss die Gegenseite nur am
        # Verbindungsende, dass alles da ist.
        if not res.headers.get("Content-Length"):
            self.send_header("Connection", "close")
            self.close_connection = True

        self.end_headers()

        kopiert = 0

        while True:
            stueck = res.read(262144)
            if not stueck:
                break
            self.wfile.write(stueck)
            kopiert += len(stueck)

        print(f"  {self.command:9s} {res.status}  {kurz[:70]}  {kopiert} B", flush=True)

    def antwort(self, status, koerper, content_type=None):

        kurz = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("path", [""])[0]
        print(f"  {self.command:9s} {status}  {kurz[:90]}", flush=True)

        self.send_response(status)
        self.cors()

        if content_type:
            self.send_header("Content-Type", content_type)

        self.send_header("Content-Length", str(len(koerper or b"")))
        self.end_headers()

        if koerper:
            self.wfile.write(koerper)

    def log_message(self, format, *args):
        pass  # eigene, kürzere Ausgabe in antwort()


for methode in METHODEN:
    if methode != "OPTIONS":
        setattr(Proxy, "do_" + methode, Proxy.weiterleiten)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


KONTEXT, KONTEXT_QUELLE = ssl_kontext()


if __name__ == "__main__":

    import sys

    adresse = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"

    print(f"Lokaler Nextcloud-Proxy auf http://{adresse}:{PORT}  ->  {NEXTCLOUD}")
    print(f"Zertifikate: {KONTEXT_QUELLE}")
    print("Beenden mit Ctrl-C.\n")

    with Server((adresse, PORT), Proxy) as srv:
        srv.serve_forever()
