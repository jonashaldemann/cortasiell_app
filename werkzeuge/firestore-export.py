#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Exportiert alle Firestore-Collections der Cortasiell-App als JSON-Dateien.

Rein lesend. Die Firestore-Regeln dieses Projekts erlauben "read: if true"
(siehe firestore.rules), darum genuegt der oeffentliche API-Key aus
kalender/firebase-config.js - es ist kein Login noetig.

Aufruf:

    python3 werkzeuge/firestore-export.py <zielordner>

Erzeugt pro Collection eine Datei (tage.json, ereignisse.json, ...) plus
_alles.json mit allem zusammen. Gedacht als Sicherung vor dem Umzug auf
Nextcloud und als Grundlage fuer den Import dorthin.
"""

import json
import os
import sys
import urllib.parse
import urllib.request

PROJEKT = "cortasiell-app"
API_KEY = "AIzaSyD1abE2XeyYAtiXLlJLQTk5SguahWJJ8xE"

COLLECTIONS = [
    "tage",
    "ereignisse",
    "projekte",
    "einkaufsliste",
    "menuplan",
    "notizen",
    "adressen",
    "konfiguration",
]

BASIS = (
    f"https://firestore.googleapis.com/v1/projects/{PROJEKT}"
    "/databases/(default)/documents"
)


def wert(v):
    """Ein Firestore-Wertobjekt in ein normales Python-Objekt umwandeln."""

    if "nullValue" in v:
        return None
    if "booleanValue" in v:
        return v["booleanValue"]
    if "integerValue" in v:
        return int(v["integerValue"])
    if "doubleValue" in v:
        return v["doubleValue"]
    if "timestampValue" in v:
        return v["timestampValue"]
    if "stringValue" in v:
        return v["stringValue"]
    if "arrayValue" in v:
        return [wert(x) for x in v["arrayValue"].get("values", [])]
    if "mapValue" in v:
        return {k: wert(x) for k, x in v["mapValue"].get("fields", {}).items()}

    return v


def hole(collection):
    """Alle Dokumente einer Collection holen (mit Seitenweiterschaltung)."""

    dokumente = {}
    token = None

    while True:

        parameter = {"key": API_KEY, "pageSize": "300"}

        if token:
            parameter["pageToken"] = token

        url = (
            f"{BASIS}/{urllib.parse.quote(collection)}"
            f"?{urllib.parse.urlencode(parameter)}"
        )

        with urllib.request.urlopen(url, timeout=30) as antwort:
            daten = json.load(antwort)

        for d in daten.get("documents", []):
            name = d["name"].rsplit("/", 1)[-1]
            dokumente[name] = {k: wert(v) for k, v in d.get("fields", {}).items()}

        token = daten.get("nextPageToken")

        if not token:
            break

    return dokumente


def main():

    if len(sys.argv) != 2:
        print(__doc__)
        return 1

    ziel = sys.argv[1]
    os.makedirs(ziel, exist_ok=True)

    gesamt = {}

    for collection in COLLECTIONS:

        try:

            dokumente = hole(collection)
            gesamt[collection] = dokumente

            pfad = os.path.join(ziel, collection + ".json")

            with open(pfad, "w", encoding="utf-8") as f:
                json.dump(dokumente, f, ensure_ascii=False, indent=2, sort_keys=True)

            print(f"  {collection:16s} {len(dokumente):4d} Dokumente")

        except Exception as fehler:

            print(f"  {collection:16s} FEHLER: {fehler}")

    with open(os.path.join(ziel, "_alles.json"), "w", encoding="utf-8") as f:
        json.dump(gesamt, f, ensure_ascii=False, indent=2, sort_keys=True)

    anzahl = sum(len(v) for v in gesamt.values())
    print(f"\nGesamt: {anzahl} Dokumente -> {ziel}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
