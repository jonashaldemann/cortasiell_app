#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Projekt-Anhänge von Google Drive auf die Nextcloud umziehen.

Bis jetzt landeten die Anhänge der Projekte (Offerten, Pläne, PDFs) über
ein Apps Script in Google Drive, unter "Cortasiell Projekte/<Projekt-ID>/"
und freigegeben für "jeder, der den Link hat". In projekte.json stehen
dazu dateiUrl und dateiId.

Neu liegen sie auf der Nextcloud, im selben freigegebenen Ordner wie die
Daten:

    anhaenge/<Projekt-ID>/<dateiname>

Damit sind sie im TimeMachine-Backup und nur für Angemeldete lesbar. In
projekte.json steht dann dateiPfad statt dateiUrl/dateiId - genau das,
was projekte/projekte.js seit dem Umbau schreibt und liest.

Das Skript läuft einmalig auf dem eigenen Rechner. Es rührt Google Drive
nicht an: die Dateien bleiben dort liegen, bis du den Ordner von Hand
löschst. So lässt sich der Umzug jederzeit nachkontrollieren.

    # erst nur anschauen (Vorgabe - schreibt nichts)
    python3 werkzeuge/drive-zu-nextcloud.py

    # dann wirklich umziehen
    python3 werkzeuge/drive-zu-nextcloud.py --schreiben

Kommt eine Datei nicht aus Drive herunter (das passiert, wenn die
Freigabe inzwischen entfernt wurde), lädst du sie von Hand herunter und
gibst den Ordner mit:

    python3 werkzeuge/drive-zu-nextcloud.py --schreiben --aus-ordner ~/Downloads

Das Passwort ist dasselbe, das in der App beim Zahnrad eingegeben wird
(das Passwort des Freigabelinks). Es wird nur abgefragt, nie gespeichert.
"""

import argparse
import base64
import getpass
import json
import os
import re
import ssl
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

# Dieselben Werte wie in shared/speicher.js - dort ZUGANGSART
# "freigabe", FREIGABE_TOKEN und FREIGABE_UNTERORDNER.
NEXTCLOUD = "https://231121p3noy7vr3b2no.nextcloud.hosting.zone"
FREIGABE_TOKEN = "CfygGyPDgptWnB9"
FREIGABE_UNTERORDNER = ""
ANHANG_ORDNER = "anhaenge"

# Ohne browserartigen User-Agent stuft die Hosting-Firewall die Anfrage
# als Bot ein (gleiche Erfahrung wie im Proxy, siehe lokaler-proxy.py).
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
)


# ------------------------------------------------------------
# Zertifikate
# ------------------------------------------------------------

# Wurzelzertifikate für HTTPS. Das Python von python.org bringt auf dem
# Mac keine mit - es benutzt nicht den Schlüsselbund des Systems,
# sondern will, dass man nach der Installation einmal "Install
# Certificates.command" ausführt. Ohne das scheitert jede Verbindung mit
# CERTIFICATE_VERIFY_FAILED. Statt das zu verlangen, nehmen wir die
# Sammlung, die auf dem Rechner sowieso liegt: certifi, wenn es da ist,
# sonst die Sammlung des Systems unter /etc/ssl/cert.pem.
# (Dieselbe Stelle gibt es in lokaler-proxy.py.)
CA_KANDIDATEN = [
    "/etc/ssl/cert.pem",                           # macOS und viele Linux
    "/opt/homebrew/etc/ca-certificates/cert.pem",  # Homebrew (Apple Silicon)
    "/usr/local/etc/ca-certificates/cert.pem",     # Homebrew (Intel)
    "/etc/pki/tls/certs/ca-bundle.crt",            # Fedora, RHEL
]


def ssl_kontext():

    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where()), "certifi"
    except ImportError:
        pass

    for pfad in CA_KANDIDATEN:
        if os.path.isfile(pfad):
            return ssl.create_default_context(cafile=pfad), pfad

    return ssl.create_default_context(), "Python-Standard"


KONTEXT, KONTEXT_QUELLE = ssl_kontext()


# ------------------------------------------------------------
# Nextcloud
# ------------------------------------------------------------

def dav_url(pfad=""):
    unterordner = FREIGABE_UNTERORDNER.strip("/")
    teile = [t for t in [unterordner, pfad] if t]
    rest = "/".join(teile)
    # Jedes Segment einzeln kodieren - der Schrägstrich muss stehen
    # bleiben, Leerzeichen und Umlaute dürfen es nicht.
    sicher = "/".join(urllib.parse.quote(t, safe="") for t in rest.split("/") if t)
    return f"{NEXTCLOUD}/public.php/dav/files/{FREIGABE_TOKEN}/{sicher}"


def nextcloud(methode, pfad, passwort, koerper=None, content_type=None):
    """Eine WebDAV-Anfrage. Gibt (status, bytes) zurück."""

    anmeldung = base64.b64encode(f"{FREIGABE_TOKEN}:{passwort}".encode("utf-8")).decode()

    kopf = {
        "Authorization": "Basic " + anmeldung,
        "User-Agent": USER_AGENT,
        "Accept": "*/*",
    }

    if content_type:
        kopf["Content-Type"] = content_type

    req = urllib.request.Request(dav_url(pfad), data=koerper, method=methode, headers=kopf)

    try:
        with urllib.request.urlopen(req, timeout=60, context=KONTEXT) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as fehler:
        return fehler.code, fehler.read()
    except urllib.error.URLError as fehler:
        raise SystemExit(f"Keine Verbindung zur Nextcloud: {fehler.reason}")


def ordner_anlegen(pfad, passwort):
    """MKCOL. 405 heisst "gibt es schon" und ist in Ordnung."""

    status, _ = nextcloud("MKCOL", pfad, passwort)

    if status not in (201, 405):
        raise RuntimeError(f"Ordner '{pfad}' konnte nicht angelegt werden (Status {status})")


# ------------------------------------------------------------
# Dateinamen - muss mit dateinameBereinigen() in
# shared/speicher.js übereinstimmen, sonst findet die App die Datei nicht.
# ------------------------------------------------------------

UMLAUTE = {"ß": "ss", "ä": "ae", "ö": "oe", "ü": "ue", "Ä": "Ae", "Ö": "Oe", "Ü": "Ue"}


def dateiname_bereinigen(roh):

    name = str(roh or "datei")

    for zeichen, ersatz in UMLAUTE.items():
        name = name.replace(zeichen, ersatz)

    name = unicodedata.normalize("NFD", name)
    name = "".join(z for z in name if not unicodedata.combining(z))
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name)
    name = re.sub(r"^[._]+", "", name)
    name = name[-120:]

    return name or "datei"


# ------------------------------------------------------------
# Google Drive
# ------------------------------------------------------------

def aus_drive_holen(datei_id):
    """Lädt eine "jeder mit dem Link"-Datei. Gibt bytes oder None."""

    url = f"https://drive.google.com/uc?export=download&id={urllib.parse.quote(datei_id)}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})

    try:
        with urllib.request.urlopen(req, timeout=120, context=KONTEXT) as res:
            inhalt = res.read()
            typ = res.headers.get("Content-Type", "")
    except urllib.error.URLError as fehler:
        print(f"      Drive meldet: {fehler}")
        return None

    # Statt der Datei kommt die Anmelde- oder Virenwarnseite zurück.
    if typ.startswith("text/html"):
        return None

    return inhalt


def aus_ordner_holen(ordner, dateiname):
    """Sucht eine von Hand heruntergeladene Datei."""

    if not ordner:
        return None

    pfad = os.path.join(os.path.expanduser(ordner), dateiname)

    if not os.path.isfile(pfad):
        return None

    with open(pfad, "rb") as f:
        return f.read()


# ------------------------------------------------------------
# Hauptlauf
# ------------------------------------------------------------

def main():

    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--schreiben", action="store_true",
                        help="wirklich hochladen und projekte.json ändern (ohne das nur anschauen)")
    parser.add_argument("--aus-ordner", default=None,
                        help="Ordner mit von Hand heruntergeladenen Dateien (Rückfallebene)")
    args = parser.parse_args()

    trocken = not args.schreiben

    print(f"Nextcloud:    {NEXTCLOUD}")
    print(f"Zertifikate:  {KONTEXT_QUELLE}")
    print("Modus:        " + ("NUR ANSCHAUEN (es wird nichts geändert)" if trocken else "SCHREIBEN"))
    print()

    passwort = os.environ.get("CORTASIELL_PASSWORT") or getpass.getpass(
        "Passwort des Freigabelinks (wie in der App beim Zahnrad): ")

    if not passwort:
        print("Kein Passwort - Abbruch.")
        return 1

    status, roh = nextcloud("GET", "projekte.json", passwort)

    if status == 401:
        print("Passwort stimmt nicht.")
        return 1

    if status != 200:
        print(f"projekte.json liess sich nicht lesen (Status {status}).")
        return 1

    projekte = json.loads(roh.decode("utf-8"))

    if not isinstance(projekte, list):
        print("projekte.json ist keine Liste - Abbruch.")
        return 1

    offen = [p for p in projekte
             if p.get("dateiId") and not p.get("dateiPfad")]

    schon_da = [p for p in projekte if p.get("dateiPfad")]

    print(f"{len(projekte)} Projekte, {len(schon_da)} schon auf der Nextcloud, "
          f"{len(offen)} noch in Drive.\n")

    if not offen:
        print("Nichts zu tun.")
        return 0

    if not trocken:
        ordner_anlegen(ANHANG_ORDNER, passwort)

    umgezogen = 0
    gescheitert = []

    for projekt in offen:

        titel = projekt.get("titel") or "(ohne Titel)"
        datei_id = projekt["dateiId"]
        name = dateiname_bereinigen(projekt.get("dateiName") or "anhang")
        ziel = f"{ANHANG_ORDNER}/{projekt['id']}/{name}"

        print(f"  {titel}")
        print(f"      {projekt.get('dateiName') or '?'}  ->  {ziel}")

        if trocken:
            continue

        inhalt = (aus_ordner_holen(args.aus_ordner, projekt.get("dateiName") or "")
                  or aus_drive_holen(datei_id))

        if inhalt is None:
            print("      konnte nicht geladen werden - bleibt wie es ist")
            gescheitert.append((titel, projekt.get("dateiName")))
            continue

        ordner_anlegen(f"{ANHANG_ORDNER}/{projekt['id']}", passwort)

        status, antwort = nextcloud("PUT", ziel, passwort, koerper=inhalt,
                                    content_type="application/octet-stream")

        if status not in (201, 204):
            print(f"      Hochladen fehlgeschlagen (Status {status})")
            gescheitert.append((titel, projekt.get("dateiName")))
            continue

        print(f"      {len(inhalt):,} Bytes übertragen")

        projekt["dateiPfad"] = ziel
        projekt["dateiName"] = name
        projekt.pop("dateiUrl", None)
        projekt.pop("dateiId", None)

        # Ohne neues updatedAt hielte ein Gerät mit altem Zwischenstand
        # seine Fassung für die neuere und schriebe sie zurück.
        projekt["updatedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

        umgezogen += 1

    print()

    if trocken:
        print("Nur angeschaut. Mit --schreiben wird es ernst.")
        return 0

    if umgezogen:

        status, _ = nextcloud("PUT", "projekte.json", passwort,
                              koerper=json.dumps(projekte, ensure_ascii=False, indent=2).encode("utf-8"),
                              content_type="application/json")

        if status not in (201, 204):
            print(f"ACHTUNG: projekte.json liess sich nicht zurückschreiben (Status {status}).")
            print("Die Dateien liegen auf der Nextcloud, die Verweise zeigen aber noch nach Drive.")
            return 1

        print(f"{umgezogen} Anhang/Anhänge umgezogen, projekte.json aktualisiert.")

    if gescheitert:
        print("\nNicht umgezogen:")
        for titel, dateiname in gescheitert:
            print(f"  - {titel}: {dateiname}")
        print("\nDiese Dateien von Hand aus Drive herunterladen und das Skript")
        print("nochmals mit --aus-ordner <Ordner> starten.")

    print("\nDie Dateien in Google Drive sind unangetastet. Wenn in der App")
    print("alles stimmt, kann der Ordner 'Cortasiell Projekte' dort weg.")

    return 0


if __name__ == "__main__":
    sys.exit(main())
