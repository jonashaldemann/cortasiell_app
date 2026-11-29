// ALTLAST - die App lädt hier nichts mehr hoch.
//
// Anhänge liegen seit dem Umzug auf der Nextcloud (anhaenge/<ProjektId>/,
// siehe shared/speicher.js). Dieses Skript bleibt nur so lange stehen,
// wie noch Projekte mit dateiUrl/dateiId in projekte.json stecken: für
// die ruft die App weiterhin "loeschen" auf, damit beim Ersetzen oder
// Löschen eines Anhangs nichts in Drive liegen bleibt.
//
// Sobald werkzeuge/drive-zu-nextcloud.py durchgelaufen ist und der
// Ordner "Cortasiell Projekte" in Drive gelöscht wurde, kann dieses
// Apps-Script-Deployment weg - zusammen mit APPS_SCRIPT_URL und
// driveDateiLoeschen() in projekte/projekte.js.
//
// Was es tat: Datei-Uploads entgegennehmen und in Google Drive ablegen
// (ein Unterordner pro Projekt-ID unter "Cortasiell Projekte"), als
// eigenes Apps-Script-Projekt deployt (eigene Web-App-URL).

function doGet() {

    return ContentService.createTextOutput(
        "Cortasiell Projekte – Datei-Upload aktiv."
    );

}

function doPost(e) {

    const payload = JSON.parse(e.postData.contents);

    if (payload.aktion === "loeschen") {

        DriveApp.getFileById(payload.dateiId).setTrashed(true);

        return ContentService
            .createTextOutput(JSON.stringify({ ok: true }))
            .setMimeType(ContentService.MimeType.JSON);

    }

    const ordner = ordnerFuerProjekt(payload.projektId);

    const bytes = Utilities.base64Decode(payload.datenBase64);
    const blob = Utilities.newBlob(bytes, payload.mimeType, payload.dateiName);

    const datei = ordner.createFile(blob);
    datei.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

    return ContentService
        .createTextOutput(JSON.stringify({
            url: datei.getUrl(),
            dateiId: datei.getId(),
            dateiName: payload.dateiName
        }))
        .setMimeType(ContentService.MimeType.JSON);

}

function ordnerFuerProjekt(projektId) {

    const hauptordner = ordnerFinden(DriveApp.getRootFolder(), "Cortasiell Projekte")
        || DriveApp.getRootFolder().createFolder("Cortasiell Projekte");

    return ordnerFinden(hauptordner, projektId)
        || hauptordner.createFolder(projektId);

}

function ordnerFinden(elternOrdner, name) {

    const iterator = elternOrdner.getFoldersByName(name);
    return iterator.hasNext() ? iterator.next() : null;

}
