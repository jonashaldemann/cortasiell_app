// ============================================================
// Anmeldung an der Nextcloud.
//
// Die ganze Familie teilt sich einen Zugang zum Datenordner - je nach
// ZUGANGSART in shared/speicher.js ein Freigabelink mit Passwort oder
// ein gemeinsames Nextcloud-Konto. Das Passwort wird einmal pro Gerät
// eingegeben und bleibt dort im localStorage; es steht nirgends im
// Code, also auch nicht im öffentlichen Repo. Wer ausgesperrt werden
// soll, verliert den Zugang, sobald das Passwort geändert wird.
//
// Dieses Modul baut sich selbst in jede Seite ein: es hängt ein
// Zahnrad in die Kopfzeile und zeigt beim ersten Besuch den Dialog.
// Die Module selbst müssen dafür nichts tun ausser es zu importieren.
// ============================================================

import {
    benutzername,
    istDemo,
    istFreigabe,
    istLokal,
    zugangLoeschen,
    zugangPruefen,
    zugangSpeichern
} from "./speicher.js";

const ZAHNRAD_SVG =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">' +
    '<path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 6a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"/>' +
    '<path d="m19.4 13-.2-1 .2-1 1.5-1.2a.5.5 0 0 0 .1-.6l-1.4-2.4a.5.5 0 0 0-.6-.2l-1.8.7a7 7 0 0 0-1.7-1l-.3-1.9a.5.5 0 0 0-.5-.4h-2.8a.5.5 0 0 0-.5.4l-.3 1.9a7 7 0 0 0-1.7 1l-1.8-.7a.5.5 0 0 0-.6.2L3.6 9.2a.5.5 0 0 0 .1.6L5.2 11l-.2 1 .2 1-1.5 1.2a.5.5 0 0 0-.1.6l1.4 2.4c.1.2.4.3.6.2l1.8-.7c.5.4 1.1.8 1.7 1l.3 1.9c0 .2.2.4.5.4h2.8c.3 0 .5-.2.5-.4l.3-1.9a7 7 0 0 0 1.7-1l1.8.7c.2.1.5 0 .6-.2l1.4-2.4a.5.5 0 0 0-.1-.6L19.4 13Z" opacity=".55"/>' +
    "</svg>";

let overlayEl = null;

function overlayBauen() {

    if (overlayEl) {
        return overlayEl;
    }

    overlayEl = document.createElement("div");
    overlayEl.className = "overlay hidden";
    overlayEl.id = "zugangOverlay";

    overlayEl.innerHTML = `
        <div class="sheet zugang-sheet">
            <div class="sheet-head">
                <h2>Anmeldung</h2>
                <button type="button" class="icon-btn" data-zu>✕</button>
            </div>
            <p class="zugang-text">
                Die App speichert ihre Daten in der Nextcloud. Das Passwort
                wird nur auf diesem Gerät hinterlegt – einmal eintippen,
                danach nie wieder.
            </p>
            <label class="zugang-label" id="zugangBenutzerZeile">
                Benutzer
                <input type="text" id="zugangBenutzer" autocomplete="username" spellcheck="false">
            </label>
            <label class="zugang-label">
                Passwort <span class="zugang-hinweis" id="zugangPasswortHinweis"></span>
                <input type="password" id="zugangPasswort" autocomplete="current-password">
            </label>
            <p class="zugang-meldung" id="zugangMeldung"></p>
            <button type="button" id="zugangSpeichernKnopf">Anmelden</button>
            <button type="button" class="abbrechen-button" data-demo>Nur Beispieldaten ansehen</button>
            <button type="button" class="abbrechen-button hidden" data-abmelden>Abmelden</button>
        </div>
    `;

    document.body.appendChild(overlayEl);

    overlayEl.addEventListener("click", e => {
        if (e.target === overlayEl || e.target.closest("[data-zu]")) {
            schliessen();
        }
    });

    overlayEl.querySelector("[data-demo]").addEventListener("click", () => {
        localStorage.setItem("cortasiell_demo_gewollt", "ja");
        schliessen();
    });

    overlayEl.querySelector("[data-abmelden]").addEventListener("click", () => {
        zugangLoeschen();
        location.reload();
    });

    overlayEl.querySelector("#zugangSpeichernKnopf").addEventListener("click", anmelden);

    overlayEl.querySelector("#zugangPasswort").addEventListener("keydown", e => {
        if (e.key === "Enter") {
            e.preventDefault();
            anmelden();
        }
    });

    return overlayEl;

}

function schliessen() {
    overlayEl?.classList.add("hidden");
}

export function zugangOeffnen() {

    const overlay = overlayBauen();

    // Bei einer Freigabe ist der "Benutzer" der Token aus dem Code -
    // den muss niemand sehen oder eintippen.
    overlay.querySelector("#zugangBenutzerZeile").classList.toggle("hidden", istFreigabe());
    overlay.querySelector("#zugangBenutzer").value = benutzername();
    overlay.querySelector("#zugangPasswort").value = "";
    overlay.querySelector("#zugangMeldung").textContent = "";
    overlay.querySelector("#zugangPasswortHinweis").textContent = istFreigabe()
        ? "– das Passwort der Freigabe"
        : "– bei aktiver Zwei-Faktor-Anmeldung ein App-Passwort";
    overlay.querySelector("[data-abmelden]").classList.toggle("hidden", istDemo());
    overlay.querySelector("[data-demo]").classList.toggle("hidden", !istDemo());
    overlay.classList.remove("hidden");

    setTimeout(() => overlay.querySelector("#zugangPasswort").focus(), 50);

}

async function anmelden() {

    const benutzer = istFreigabe()
        ? benutzername()
        : overlayEl.querySelector("#zugangBenutzer").value.trim();
    const passwort = overlayEl.querySelector("#zugangPasswort").value;
    const meldung = overlayEl.querySelector("#zugangMeldung");
    const knopf = overlayEl.querySelector("#zugangSpeichernKnopf");

    if (istFreigabe() && !benutzer) {
        meldung.textContent =
            "Im Code ist noch kein Freigabe-Token eingetragen " +
            "(FREIGABE_TOKEN in shared/speicher.js).";
        return;
    }

    if (!benutzer || !passwort) {
        meldung.textContent = istFreigabe()
            ? "Bitte das Passwort der Freigabe eingeben."
            : "Bitte Benutzer und Passwort eingeben.";
        return;
    }

    knopf.disabled = true;
    meldung.textContent = "Wird geprüft…";

    const ergebnis = await zugangPruefen(benutzer, passwort);

    knopf.disabled = false;

    if (ergebnis.art === "app-passwort") {
        meldung.innerHTML =
            "Für diesen Benutzer ist die Anmeldung mit dem Kontopasswort gesperrt " +
            "(Zwei-Faktor-Anmeldung). Erstelle in Nextcloud als <b>" + benutzer + "</b> " +
            "unter <b>Einstellungen → Sicherheit → Geräte &amp; Sitzungen</b> ein " +
            "App-Passwort und gib dieses hier ein.";
        return;
    }

    if (ergebnis.art === "falsch") {
        // Nextcloud bremst nach mehreren Fehlversuchen absichtlich aus -
        // dann dauert auch ein richtiges Passwort plötzlich lange.
        meldung.textContent =
            "Benutzer oder Passwort stimmt nicht. Ist für diesen Benutzer die " +
            "Zwei-Faktor-Anmeldung aktiv, braucht es statt des Kennworts ein " +
            "App-Passwort (Nextcloud: Einstellungen → Sicherheit).";
        return;
    }

    if (ergebnis.art === "kein-ordner") {
        meldung.textContent = istFreigabe()
            ? "Die Freigabe gibt es nicht (mehr) – stimmt der Token im Code?"
            : "Anmeldung hat geklappt, aber der Ordner ist für diesen Benutzer nicht " +
              "sichtbar. Wurde die Freigabe von " + benutzer + " schon angenommen?";
        return;
    }

    if (ergebnis.art === "netz") {
        meldung.textContent = istLokal()
            ? "Keine Verbindung zum lokalen Proxy – läuft werkzeuge/lokaler-proxy.py?"
            : "Keine Verbindung zu Nextcloud.";
        return;
    }

    if (ergebnis.art === "status") {
        meldung.textContent = `Status ${ergebnis.status}` +
            (ergebnis.grund ? ` – ${ergebnis.grund}` : "") + ".";
        return;
    }

    zugangSpeichern(benutzer, passwort);
    localStorage.removeItem("cortasiell_demo_gewollt");
    location.reload();

}

// Zahnrad in die Kopfzeile des jeweiligen Moduls hängen - die Module
// haben alle entweder .kopfzeile (die meisten) oder .kal-kopf (Kalender).
function zahnradEinbauen() {

    const kopf = document.querySelector(".kopfzeile, .kal-kopf");

    if (!kopf || document.getElementById("zugangKnopf")) {
        return;
    }

    const knopf = document.createElement("button");

    knopf.id = "zugangKnopf";
    knopf.type = "button";
    knopf.className = "icon-btn";
    knopf.title = istDemo() ? "Anmelden" : "Zugang ändern";
    knopf.setAttribute("aria-label", knopf.title);
    knopf.innerHTML = ZAHNRAD_SVG;
    knopf.addEventListener("click", zugangOeffnen);

    if (istDemo()) {
        knopf.classList.add("zugang-noetig");
    }

    // Vor das Haus-Symbol, damit die Startseite ganz rechts bleibt.
    const heim = kopf.querySelector('a[href="../"], a[href="./"]');

    kopf.insertBefore(knopf, heim || null);

}

function starten() {

    zahnradEinbauen();

    // Beim ersten Besuch ohne Zugangsdaten gleich fragen - ausser der
    // Besuch hat sich ausdrücklich für die Beispieldaten entschieden.
    if (istDemo() && localStorage.getItem("cortasiell_demo_gewollt") !== "ja") {
        zugangOeffnen();
    }

}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", starten);
} else {
    starten();
}
