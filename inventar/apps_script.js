function doGet(e) {

  // Bewusst per GET statt POST: POST-Antworten von Apps-Script-Web-Apps
  // kommen beim automatischen Redirect-Folgen (macht sowohl fetch() im
  // Browser als auch curl -L) zuverlässig als kaputter 405 zurück - ein
  // altbekanntes Google-Apps-Script-Verhalten, unabhängig vom eigenen
  // Code. GET funktioniert dagegen nachweislich (siehe Rest dieser
  // Funktion), deshalb hängt sich diese Aktion hier mit dran statt in
  // doPost().
  if (e && e.parameter && e.parameter.aktion === "menuvorschlaege") {
    return ContentService
      .createTextOutput(JSON.stringify(holeMenuvorschlaege()))
      .setMimeType(ContentService.MimeType.JSON);
  }

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName("Inventurdaten");

  const daten =
    sheet.getDataRange().getValues();

  const result = [];

  for (let i = 1; i < daten.length; i++) {

    result.push({
      zeile: i + 1,
      ort: daten[i][0],
      produkt: daten[i][1],
      erfassungstyp: daten[i][2],
      info: daten[i][3],
      einheit: daten[i][4],
      inventartyp: daten[i][5],
      erfasstId: daten[i][7]
    });

  }

  return ContentService
    .createTextOutput(
      JSON.stringify(result)
    )
    .setMimeType(
      ContentService.MimeType.JSON
    );

}

function doPost(e) {

  const payload =
    JSON.parse(e.postData.contents);

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName("Inventurdaten");

  const daten =
    payload.daten || [];

  daten.forEach(eintrag => {

    // Spalte D = Info
    sheet
      .getRange(eintrag.zeile, 4)
      .setValue(eintrag.wert);

    // Spalte F = Inventartyp (wird manuell im Sheet gepflegt, hier nicht beschrieben)

    // Spalte G = Letzte Inventur (Datum + Uhrzeit)
    const zeitstempelZelle =
      sheet.getRange(eintrag.zeile, 7);

    zeitstempelZelle.setValue(new Date());
    zeitstempelZelle.setNumberFormat("dd.MM.yyyy HH:mm");

  });

  const neu =
    payload.neu || [];

  if (neu.length > 0) {

    // Bereits vorhandene Erfasst-IDs einlesen, um bei wiederholten
    // Sync-Versuchen keine doppelten Zeilen anzuhängen (im Gegensatz
    // zu den Updates oben ist appendRow nicht von selbst
    // wiederholungssicher).
    const anzahlZeilen =
      Math.max(sheet.getLastRow() - 1, 1);

    const vorhandeneIds =
      sheet
        .getRange(2, 8, anzahlZeilen, 1)
        .getValues()
        .flat();

    neu.forEach(eintrag => {

      if (vorhandeneIds.includes(eintrag.tempId)) {
        return; // schon vorhanden, überspringen
      }

      sheet.appendRow([
        eintrag.ort || "",
        eintrag.produkt || "",
        "",                    // Erfassungstyp: später manuell im Sheet
        eintrag.menge || "",
        "",                    // Einheit: später manuell im Sheet
        "",                    // Inventartyp: später manuell im Sheet
        new Date(),
        eintrag.tempId
      ]);

    });

  }

  return ContentService
    .createTextOutput("POST OK");
}


// Grobe Einschätzung "ist das (noch) vorhanden?" je nach Erfassungstyp
// (Spalte C) – dieselbe Logik wie in app.js beim Anzeigen der Frage,
// hier nur zur Entscheidung, was in den KI-Prompt aufgenommen wird.
function istVorhanden(erfassungstyp, info) {

  const typ = String(erfassungstyp || "").trim();
  const wert = String(info || "").trim().toLowerCase();

  if (typ === "Menge") {
    return Number(info) > 0;
  }

  // "vorhanden" / "genügend" / "Minimum N" (oder alte nackte Zahl) –
  // alles Ja/Nein-Fragen, "ja" heisst vorhanden bzw. genügend vorhanden.
  return wert === "ja";

}

// Google-Modelle antworten gelegentlich mit 503 ("high demand", meist
// kurz nach Release eines neuen Modells) oder 429 (Rate-Limit) - beides
// typischerweise vorübergehend. Statt sofort aufzugeben, bis zu 3x mit
// steigender Wartezeit erneut versuchen, bevor der letzte (dann auch
// fehlerhafte) Versuch zurückgegeben wird.
function rufeGeminiMitRetry(url, options, maxVersuche) {

  maxVersuche = maxVersuche || 5;

  for (let versuch = 1; versuch <= maxVersuche; versuch++) {

    const antwort = UrlFetchApp.fetch(url, options);
    const status = antwort.getResponseCode();

    if ((status !== 503 && status !== 429) || versuch === maxVersuche) {
      return antwort;
    }

    Utilities.sleep(Math.min(3000 * versuch, 10000)); // 3s, 6s, 9s, 10s, ...

  }

}

// Liest den aktuellen Vorrat aus dem Sheet, schickt ihn an die
// Anthropic-API und lässt 3 Rezeptvorschläge erstellen, die möglichst
// viel davon nutzen. Erwartet einen API-Key in den Script-Properties
// (Projekteinstellungen -> Script-Properties -> ANTHROPIC_API_KEY),
// damit der Key nicht im Code/Repo landet.
// --- Wochenkontingent für die KI-Vorschläge ---
//
// Google bietet für die Gemini-API keine Wochengrenze an (nur ein
// experimentelles Monatslimit pro Projekt und feste Tier-Obergrenzen, die
// weit über dem liegen, was hier je anfällt). Deshalb zählt das Skript
// selbst: Verbrauchte Tokens pro Kalenderwoche werden in den
// Script-Properties mitgeführt, und ist die Grenze erreicht, gibt es bis
// Montag eine freundliche Absage statt eines Aufrufs. Ein Aufruf braucht
// etwa 2'000-3'000 Tokens (Inventar hinein, drei Rezepte heraus).
const MAX_TOKENS_PRO_WOCHE = 50000; // ≈ 15-20 Vorschlagsrunden

function wochenSchluessel() {
  // "2026-W48" - Montag als Wochenbeginn, wie im Kalender der App.
  const d = new Date();
  const tag = (d.getDay() + 6) % 7; // Mo=0 ... So=6
  const donnerstag = new Date(d);
  donnerstag.setDate(d.getDate() - tag + 3);
  const jahrStart = new Date(donnerstag.getFullYear(), 0, 4);
  const woche = 1 + Math.round(((donnerstag - jahrStart) / 86400000 - 3 + ((jahrStart.getDay() + 6) % 7)) / 7);
  return donnerstag.getFullYear() + "-W" + String(woche).padStart(2, "0");
}

function wochenVerbrauch() {
  const eigenschaften = PropertiesService.getScriptProperties();
  const woche = wochenSchluessel();
  if (eigenschaften.getProperty("VERBRAUCH_WOCHE") !== woche) {
    return { woche, tokens: 0 };
  }
  return { woche, tokens: Number(eigenschaften.getProperty("VERBRAUCH_TOKENS") || 0) };
}

function wochenVerbrauchBuchen(tokens) {
  const eigenschaften = PropertiesService.getScriptProperties();
  const stand = wochenVerbrauch();
  eigenschaften.setProperties({
    VERBRAUCH_WOCHE: stand.woche,
    VERBRAUCH_TOKENS: String(stand.tokens + tokens)
  });
}

function holeMenuvorschlaege() {

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName("Inventurdaten");

  const daten =
    sheet.getDataRange().getValues();

  const vorhandeneProdukte = [];

  for (let i = 1; i < daten.length; i++) {

    const ort = daten[i][0];
    const produkt = String(daten[i][1] || "").trim();
    const erfassungstyp = daten[i][2];
    const info = daten[i][3];

    if (produkt && istVorhanden(erfassungstyp, info)) {
      vorhandeneProdukte.push(ort ? `${produkt} (${ort})` : produkt);
    }

  }

  if (vorhandeneProdukte.length === 0) {
    return { fehler: "Keine als vorhanden erfassten Produkte im Inventar gefunden." };
  }

  const apiKey =
    PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY");

  if (!apiKey) {
    return { fehler: "Kein Gemini-API-Key hinterlegt (Script-Properties: GEMINI_API_KEY fehlt)." };
  }

  const verbrauch = wochenVerbrauch();

  if (verbrauch.tokens >= MAX_TOKENS_PRO_WOCHE) {
    return {
      fehler: "Wochenkontingent für KI-Vorschläge ausgeschöpft (" +
        verbrauch.tokens.toLocaleString("de-CH") + " von " +
        MAX_TOKENS_PRO_WOCHE.toLocaleString("de-CH") + " Tokens in " + verbrauch.woche +
        "). Ab Montag geht es weiter."
    };
  }

  const prompt =
    "Aktueller Vorrat einer Ferienhütte:\n\n" +
    vorhandeneProdukte.join("\n") +
    "\n\nSchlage genau 3 Rezepte vor, die sich möglichst gut aus diesem " +
    "Vorrat kochen lassen, mit möglichst wenigen zusätzlichen Zutaten. " +
    "Antworte AUSSCHLIESSLICH mit einem JSON-Array (kein Text davor/danach, " +
    "keine Markdown-Codeblöcke), jedes Element mit den Feldern: " +
    "\"titel\" (string), \"zubereitung\" (string, 2-3 Sätze), " +
    "\"zusatzZutaten\" (Array von Strings, leeres Array falls keine " +
    "zusätzlichen Zutaten nötig sind).";

  // "gemini-2.5-flash" ist für neue Nutzer nicht mehr verfügbar (Stand
  // September 2026, Google-Fehlermeldung empfiehlt "gemini-3.8-flash") -
  // das feste Versionsdatum hatte aber wiederholt "high demand"-503-Fehler
  // (vermutlich ein sehr neues Modell mit noch knapper Kapazität). Der
  // rollende Alias "gemini-flash-latest" zeigt immer auf das aktuell von
  // Google empfohlene, breiter verfügbare Flash-Modell statt auf eine
  // konkrete (möglicherweise knappe oder später veraltete) Version.
  const modell = "gemini-flash-latest";

  const antwort = rufeGeminiMitRetry(
    "https://generativelanguage.googleapis.com/v1beta/models/" + modell + ":generateContent",
    {
      method: "post",
      contentType: "application/json",
      headers: {
        "x-goog-api-key": apiKey
      },
      payload: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" }
      }),
      muteHttpExceptions: true
    }
  );

  const status = antwort.getResponseCode();
  const body = JSON.parse(antwort.getContentText());

  if (status === 402) {
    // Prepaid-Guthaben aufgebraucht oder nach 12 Monaten verfallen.
    return {
      fehler: "Gemini-Guthaben ist aufgebraucht oder verfallen. In Google AI Studio " +
        "(aistudio.google.com → Billing) neu aufladen, Mindestbetrag 5 $. " +
        "Originalmeldung: " + (body.error?.message || "")
    };
  }

  if (status !== 200) {
    return { fehler: "Gemini-API-Fehler (" + status + "): " + (body.error?.message || antwort.getContentText()) };
  }

  // Verbrauch mitzählen - totalTokenCount umfasst Eingabe und Ausgabe.
  // Fehlt die Angabe einmal, grosszügig schätzen, damit das Kontingent
  // nie stillschweigend unterlaufen wird.
  const verbrauchteTokens =
    (body.usageMetadata && body.usageMetadata.totalTokenCount) || 3000;
  wochenVerbrauchBuchen(verbrauchteTokens);

  const text =
    (body.candidates && body.candidates[0] && body.candidates[0].content &&
     body.candidates[0].content.parts && body.candidates[0].content.parts[0] &&
     body.candidates[0].content.parts[0].text) || "[]";

  let rezepte;

  try {
    rezepte = JSON.parse(text);
  } catch (fehler) {
    // Falls das Modell doch nicht sauberes JSON liefert, Rohtext
    // trotzdem anzeigen statt nur einen Fehler zu werfen.
    return { rezepte: [{ titel: "Antwort konnte nicht als JSON gelesen werden", zubereitung: text, zusatzZutaten: [] }] };
  }

  if (!Array.isArray(rezepte) || rezepte.length === 0) {

    // Leere Antwort ohne erkennbaren Fehlercode - lieber Rohtext +
    // finishReason als Fehlermeldung zurückgeben, damit das direkt im
    // Menüplan-Overlay sichtbar ist statt nur ein stummes "keine
    // Vorschläge" (spart eine weitere Runde über den Skript-Editor).
    const finishReason = body.candidates && body.candidates[0] && body.candidates[0].finishReason;

    return {
      fehler: "Leere/unerwartete Antwort von Gemini (finishReason: " + finishReason +
        "). Rohtext: " + text.slice(0, 300) +
        " - meist ein einmaliger Ausrutscher, bitte nochmal versuchen."
    };

  }

  return { rezepte };

}

// Manueller Test im Skript-Editor: Funktion oben im Dropdown auswählen,
// "Ausführen" klicken, Ergebnis erscheint im Ausführungsprotokoll -
// kein Deploy nötig. Wird von doGet/doPost nicht aufgerufen, rein zur
// Fehlersuche.
function testMenuvorschlaege() {
  console.log(JSON.stringify(holeMenuvorschlaege()));
}

function testDaten() {

    const sheet = SpreadsheetApp
        .getActiveSpreadsheet()
        .getSheetByName("Inventurdaten");

    sheet.appendRow([
        "Testort",
        "Testprodukt",
        "vorhanden",
        "ja",
        "Stk",
        "nur das nötigste",
        new Date()
    ]);

}