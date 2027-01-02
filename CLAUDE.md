# Cortasiell-App — Hinweise für die Arbeit mit Claude

Familien-App zum Rustico im Valle Onsernone: Kalender, Projekte,
Einkauf, Menüplan, Notizen, Adressen, Inventar, 3D-Modelle.

## todo.txt

Jonas schreibt dort hinein, was offen ist. **Erledigte Punkte gleich
löschen**, sobald sie umgesetzt und geprüft sind — nicht abhaken,
nicht liegen lassen. Die Datei ist eine Arbeitsliste, kein Protokoll;
was erledigt wurde, steht in der Commit-Geschichte.

## Sprache

Alles auf Deutsch: Code, Kommentare, Commits, Oberfläche. Schweizer
Rechtschreibung, also **kein ß**. Bezeichner im Code sind deutsch
(`anhangHolen`, `schnittNachfuehren`), nicht englisch.

Kommentare erklären das **Warum**, nicht das Was — besonders dort, wo
etwas überraschend ist. Die bestehenden Dateien machen das vor; ihre
Kopfkommentare sind die eigentliche Dokumentation des Projekts.

## Commits

Deutsch, Betreff ohne Umlaute (`ae oe ue ss`), Form
`Bereich: was sich ändert`. Darunter ein ausführlicher Rumpf: was das
Problem war, warum diese Lösung, und **womit es geprüft wurde** —
gemessene Zahlen statt "getestet". Abschluss:

    Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>

Committen und pushen nur, wenn Jonas es sagt.

## Aufbau

Reine statische Seiten, **kein Build**: Vanilla-ES-Module, direkt von
GitHub Pages ausgeliefert. Ein Ordner je Bereich, dazu `shared/`.

Daten liegen als JSON auf der eigenen Nextcloud, nicht in einer
Cloud-Datenbank — damit sie über den Nextcloud-Client ins
TimeMachine-Backup wandern. Der Browser spricht nicht direkt mit
Nextcloud (WebDAV schickt keine CORS-Kopfzeilen), sondern über einen
Proxy: produktiv `werkzeuge/worker/worker.js` (Cloudflare), lokal
`werkzeuge/lokaler-proxy.py`. **Beide müssen sich gleich verhalten** —
ein Unterschied dort hat schon einen Fehler bis auf die Live-Seite
kommen lassen.

Wie das im Einzelnen funktioniert, steht in den Kopfkommentaren von
`shared/speicher.js`, `shared/zugang.js` und `werkzeuge/worker/worker.js`.
Dort nachlesen, statt es hier zu wiederholen.

## Farben

Ausschliesslich aus `shared/farbpalette.css`. Nirgends feste Farbwerte
(`#…`, `rgb()`) — auch nicht in neuen Modulen. Die App hat genau eine
Farbe; Unterschiede entstehen durch Tonstufen, nicht durch Buntheit.

## Lokal entwickeln

    python3 -m http.server 8000 --bind 127.0.0.1   # im Projektordner
    python3 werkzeuge/lokaler-proxy.py

Dann `http://localhost:8000/` öffnen. `shared/speicher.js` erkennt
localhost und nimmt automatisch den lokalen Proxy.

## Testen

**Nie gegen die echte Nextcloud testen** und nie gegen das produktive
Google Sheet (Inventar). Stattdessen einen Ersatz-Server davorstellen,
der dasselbe Protokoll spricht — so sind die 3D-Modelle und der
Worker geprüft worden, samt echtem PROPFIND-XML.

Was sich messen lässt, messen: Byte-Zahlen, Speicherverbrauch,
Millisekunden. Bei allem Sichtbaren ein Bildschirmfoto ansehen, nicht
nur das Protokoll lesen — mehrere Fehler in diesem Projekt waren nur
im Bild zu erkennen.

Ungeprüfte Stellen im Ergebnis benennen, statt sie als erledigt
auszugeben.
