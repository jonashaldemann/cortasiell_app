#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Wandelt den Firestore-Export in die Nextcloud-Dateien der neuen App um.

    python3 werkzeuge/firestore-export.py _export
    python3 werkzeuge/firestore-zu-nextcloud.py _export _nextcloud

Danach liegen in _nextcloud/ genau die Dateien, die in den freigegebenen
Nextcloud-Ordner cortasiell_app/ gehoeren.

Was dabei umgebaut wird:

- tage/{datum}.personen (die alten, von Hand gesetzten Personen-Balken)
  werden zu ganztaegigen Ereignissen: je zusammenhaengendem Zeitraum und
  Name ein Ereignis mit dem Namen als Titel. Danach gibt es kein
  abgeleitetes "personen"-Feld mehr - Menueplan und Einkaufsliste
  erkennen die Namen direkt in den Ereignistiteln (shared/namen.js).
- tage/{datum}.aktivitaet (die alten Tagesnotizen) werden ebenfalls zu
  ganztaegigen Ereignissen.
- Alle gefundenen Personennamen landen in konfiguration.json unter der
  id "namen" - das ist die gelernte Namensliste der Erkennung.
- Jeder Eintrag bekommt ein "updatedAt" (aus erstelltAm, sonst der
  Zeitpunkt der Umwandlung); danach verwaltet shared/speicher.js es.
"""

import json
import os
import re
import sys
from datetime import date, datetime, timedelta, timezone

UMWANDLUNGSZEIT = datetime.now(timezone.utc).isoformat()

# Datei im Zielordner -> Firestore-Collection, die unveraendert
# uebernommen wird (nur id + updatedAt kommen dazu).
EINFACH = {
    "einkaufsliste.json": "einkaufsliste",
    "notizen.json": "notizen",
    "adressen.json": "adressen",
    "projekte.json": "projekte",
    "menuplan.json": "menuplan",
}


def lies(ordner, name):
    pfad = os.path.join(ordner, name + ".json")
    if not os.path.exists(pfad):
        print(f"  (keine {name}.json gefunden)")
        return {}
    with open(pfad, encoding="utf-8") as f:
        return json.load(f)


def zeitstempel(dokument):
    """erstelltAm als updatedAt uebernehmen, sonst die Umwandlungszeit."""
    roh = dokument.get("erstelltAm")
    return roh if isinstance(roh, str) and roh else UMWANDLUNGSZEIT


def slug(text):
    ersetzungen = {"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss",
                   "Ä": "ae", "Ö": "oe", "Ü": "ue"}
    for alt, neu in ersetzungen.items():
        text = text.replace(alt, neu)
    return re.sub(r"[^a-z0-9]", "", text.lower())


def alsDatum(text):
    return date(*(int(t) for t in text.split("-")))


def laeufe(datumsliste):
    """Sortierte Datumsangaben in zusammenhaengende Zeitraeume gruppieren."""
    zeitraeume = []
    for d in sorted(datumsliste):
        heute = alsDatum(d)
        if zeitraeume and alsDatum(zeitraeume[-1][1]) + timedelta(days=1) == heute:
            zeitraeume[-1][1] = d
        else:
            zeitraeume.append([d, d])
    return zeitraeume


def baueEreignisse(quelle):
    """ereignisse + die aus tage abgeleiteten Ereignisse."""

    ereignisse = []
    namen = set()

    for doc_id, d in sorted(quelle.get("ereignisse", {}).items()):

        eintrag = {
            "id": doc_id,
            "titel": d.get("titel", ""),
            "vonDatum": d.get("vonDatum"),
            "bisDatum": d.get("bisDatum") or d.get("vonDatum"),
            "ganztags": True,
            "updatedAt": zeitstempel(d),
        }

        # Projekt-Ereignisse bleiben erhalten (das Projekte-Modul
        # schreibt sie weiter), werden im Kalender aber nicht angezeigt.
        for feld in ("projektId", "verschiebeVon", "verschiebeBis"):
            if d.get(feld):
                eintrag[feld] = d[feld]

        ereignisse.append(eintrag)

    tage = quelle.get("tage", {})

    # --- Personen-Balken -> Ereignisse ---
    proName = {}
    for datum, d in tage.items():
        for name in d.get("personen") or []:
            if isinstance(name, str) and name.strip():
                proName.setdefault(name.strip(), []).append(datum)
                namen.add(name.strip())

    for name, datumsliste in sorted(proName.items()):
        for von, bis in laeufe(datumsliste):
            ereignisse.append({
                "id": f"p-{slug(name)}-{von}",
                "titel": name,
                "vonDatum": von,
                "bisDatum": bis,
                "ganztags": True,
                "farbe": "rot",
                "updatedAt": UMWANDLUNGSZEIT,
            })

    # --- Tagesnotizen -> Ereignisse ---
    for datum, d in sorted(tage.items()):
        text = (d.get("aktivitaet") or "").strip()
        if text:
            ereignisse.append({
                "id": f"n-{datum}",
                "titel": text,
                "vonDatum": datum,
                "bisDatum": datum,
                "ganztags": True,
                "updatedAt": UMWANDLUNGSZEIT,
            })

    return ereignisse, namen


def main():

    if len(sys.argv) != 3:
        print(__doc__)
        return 1

    quellordner, zielordner = sys.argv[1], sys.argv[2]
    os.makedirs(zielordner, exist_ok=True)

    quelle = {name: lies(quellordner, name) for name in
              ["tage", "ereignisse", "projekte", "einkaufsliste",
               "menuplan", "notizen", "adressen", "konfiguration"]}

    ergebnis = {}

    ereignisse, namen = baueEreignisse(quelle)
    ergebnis["ereignisse.json"] = ereignisse

    for datei, collection in EINFACH.items():
        ergebnis[datei] = [
            {**d, "id": doc_id, "updatedAt": zeitstempel(d)}
            for doc_id, d in sorted(quelle.get(collection, {}).items())
        ]

    # Konfiguration: jede frühere konfiguration/<id> mit {optionen: [...]}
    # wird zu einem Eintrag {id, werte}. Dazu die gelernten Namen.
    konfiguration = [
        {"id": doc_id, "werte": d.get("optionen", []), "updatedAt": UMWANDLUNGSZEIT}
        for doc_id, d in sorted(quelle.get("konfiguration", {}).items())
    ]
    konfiguration.append({
        "id": "namen",
        "werte": sorted(namen),
        "updatedAt": UMWANDLUNGSZEIT,
    })
    ergebnis["konfiguration.json"] = konfiguration

    for datei, inhalt in sorted(ergebnis.items()):
        inhalt.sort(key=lambda e: str(e["id"]))
        with open(os.path.join(zielordner, datei), "w", encoding="utf-8") as f:
            json.dump(inhalt, f, ensure_ascii=False, indent=2)
        print(f"  {datei:22s} {len(inhalt):4d} Eintraege")

    print(f"\nNamen erkannt: {', '.join(sorted(namen)) or '(keine)'}")
    print(f"Fertig -> {zielordner}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
