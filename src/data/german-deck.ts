export type CefrLevel = 'A1' | 'A2' | 'B1';
export type PhraseLevel = 'DAY1' | CefrLevel;
export type Article = 'der' | 'die' | 'das';
export type PromptTopic = 'Café' | 'Travel' | 'Work' | 'Small Talk' | 'Tech';

export interface GermanNoun {
  id: string;
  level: CefrLevel;
  article: Article;
  noun: string;
  plural: string;
  en: string;
  topic: string;
}

export interface GermanPhrase {
  id: string;
  level: PhraseLevel;
  de: string;
  en: string;
  phonetic: string;
  category: string;
}

export interface DialogueTurn {
  speaker: 'A' | 'B';
  de: string;
  phonetic: string;
  en: string;
}

export interface GermanPromptCard {
  id: string;
  level: CefrLevel;
  topic: PromptTopic;
  promptDe: string;
  promptEn: string;
  starterDe: string;
  vocab: Array<{ de: string; en: string }>;
}

/**
 * Curated CEFR A1 / A2 / B1 noun deck (126 unambiguous singular nouns)
 */
export const GERMAN_NOUNS: readonly GermanNoun[] = [
  // A1 (42)
  { id: 'n001', level: 'A1', article: 'der', noun: 'Tisch', plural: 'die Tische', en: 'table', topic: 'Home' },
  { id: 'n002', level: 'A1', article: 'der', noun: 'Stuhl', plural: 'die Stühle', en: 'chair', topic: 'Home' },
  { id: 'n003', level: 'A1', article: 'die', noun: 'Tür', plural: 'die Türen', en: 'door', topic: 'Home' },
  { id: 'n004', level: 'A1', article: 'das', noun: 'Fenster', plural: 'die Fenster', en: 'window', topic: 'Home' },
  { id: 'n005', level: 'A1', article: 'das', noun: 'Buch', plural: 'die Bücher', en: 'book', topic: 'Study' },
  { id: 'n006', level: 'A1', article: 'der', noun: 'Stift', plural: 'die Stifte', en: 'pen', topic: 'Study' },
  { id: 'n007', level: 'A1', article: 'die', noun: 'Tasche', plural: 'die Taschen', en: 'bag', topic: 'Daily' },
  { id: 'n008', level: 'A1', article: 'das', noun: 'Handy', plural: 'die Handys', en: 'mobile phone', topic: 'Tech' },
  { id: 'n009', level: 'A1', article: 'der', noun: 'Schlüssel', plural: 'die Schlüssel', en: 'key', topic: 'Daily' },
  { id: 'n010', level: 'A1', article: 'die', noun: 'Uhr', plural: 'die Uhren', en: 'clock / watch', topic: 'Time' },
  { id: 'n011', level: 'A1', article: 'das', noun: 'Wasser', plural: 'die Wässer', en: 'water', topic: 'Café' },
  { id: 'n012', level: 'A1', article: 'der', noun: 'Kaffee', plural: 'die Kaffees', en: 'coffee', topic: 'Café' },
  { id: 'n013', level: 'A1', article: 'der', noun: 'Tee', plural: 'die Tees', en: 'tea', topic: 'Café' },
  { id: 'n014', level: 'A1', article: 'die', noun: 'Milch', plural: 'die Milche (rare)', en: 'milk', topic: 'Café' },
  { id: 'n015', level: 'A1', article: 'das', noun: 'Brot', plural: 'die Brote', en: 'bread', topic: 'Food' },
  { id: 'n016', level: 'A1', article: 'der', noun: 'Apfel', plural: 'die Äpfel', en: 'apple', topic: 'Food' },
  { id: 'n017', level: 'A1', article: 'die', noun: 'Banane', plural: 'die Bananen', en: 'banana', topic: 'Food' },
  { id: 'n018', level: 'A1', article: 'das', noun: 'Haus', plural: 'die Häuser', en: 'house', topic: 'Home' },
  { id: 'n019', level: 'A1', article: 'die', noun: 'Wohnung', plural: 'die Wohnungen', en: 'apartment', topic: 'Home' },
  { id: 'n020', level: 'A1', article: 'das', noun: 'Zimmer', plural: 'die Zimmer', en: 'room', topic: 'Home' },
  { id: 'n021', level: 'A1', article: 'die', noun: 'Küche', plural: 'die Küchen', en: 'kitchen', topic: 'Home' },
  { id: 'n022', level: 'A1', article: 'das', noun: 'Bad', plural: 'die Bäder', en: 'bathroom', topic: 'Home' },
  { id: 'n023', level: 'A1', article: 'der', noun: 'Freund', plural: 'die Freunde', en: 'friend (m.)', topic: 'People' },
  { id: 'n024', level: 'A1', article: 'die', noun: 'Freundin', plural: 'die Freundinnen', en: 'friend (f.)', topic: 'People' },
  { id: 'n025', level: 'A1', article: 'die', noun: 'Familie', plural: 'die Familien', en: 'family', topic: 'People' },
  { id: 'n026', level: 'A1', article: 'der', noun: 'Bahnhof', plural: 'die Bahnhöfe', en: 'train station', topic: 'Travel' },
  { id: 'n027', level: 'A1', article: 'der', noun: 'Zug', plural: 'die Züge', en: 'train', topic: 'Travel' },
  { id: 'n028', level: 'A1', article: 'der', noun: 'Bus', plural: 'die Busse', en: 'bus', topic: 'Travel' },
  { id: 'n029', level: 'A1', article: 'das', noun: 'Auto', plural: 'die Autos', en: 'car', topic: 'Travel' },
  { id: 'n030', level: 'A1', article: 'das', noun: 'Fahrrad', plural: 'die Fahrräder', en: 'bicycle', topic: 'Travel' },
  { id: 'n031', level: 'A1', article: 'die', noun: 'Straße', plural: 'die Straßen', en: 'street', topic: 'City' },
  { id: 'n032', level: 'A1', article: 'die', noun: 'Stadt', plural: 'die Städte', en: 'city', topic: 'City' },
  { id: 'n033', level: 'A1', article: 'der', noun: 'Tag', plural: 'die Tage', en: 'day', topic: 'Time' },
  { id: 'n034', level: 'A1', article: 'die', noun: 'Nacht', plural: 'die Nächte', en: 'night', topic: 'Time' },
  { id: 'n035', level: 'A1', article: 'die', noun: 'Woche', plural: 'die Wochen', en: 'week', topic: 'Time' },
  { id: 'n036', level: 'A1', article: 'das', noun: 'Jahr', plural: 'die Jahre', en: 'year', topic: 'Time' },
  { id: 'n037', level: 'A1', article: 'der', noun: 'Morgen', plural: 'die Morgen', en: 'morning', topic: 'Time' },
  { id: 'n038', level: 'A1', article: 'der', noun: 'Abend', plural: 'die Abende', en: 'evening', topic: 'Time' },
  { id: 'n039', level: 'A1', article: 'der', noun: 'Name', plural: 'die Namen', en: 'name', topic: 'People' },
  { id: 'n040', level: 'A1', article: 'die', noun: 'Nummer', plural: 'die Nummern', en: 'number', topic: 'Daily' },
  { id: 'n041', level: 'A1', article: 'der', noun: 'Preis', plural: 'die Preise', en: 'price', topic: 'Shopping' },
  { id: 'n042', level: 'A1', article: 'das', noun: 'Geld', plural: 'die Gelder', en: 'money', topic: 'Shopping' },

  // A2 (42)
  { id: 'n043', level: 'A2', article: 'der', noun: 'Flughafen', plural: 'die Flughäfen', en: 'airport', topic: 'Travel' },
  { id: 'n044', level: 'A2', article: 'das', noun: 'Ticket', plural: 'die Tickets', en: 'ticket', topic: 'Travel' },
  { id: 'n045', level: 'A2', article: 'der', noun: 'Koffer', plural: 'die Koffer', en: 'suitcase', topic: 'Travel' },
  { id: 'n046', level: 'A2', article: 'die', noun: 'Karte', plural: 'die Karten', en: 'card / map', topic: 'Travel' },
  { id: 'n047', level: 'A2', article: 'der', noun: 'Ausgang', plural: 'die Ausgänge', en: 'exit', topic: 'Travel' },
  { id: 'n048', level: 'A2', article: 'der', noun: 'Eingang', plural: 'die Eingänge', en: 'entrance', topic: 'City' },
  { id: 'n049', level: 'A2', article: 'das', noun: 'Restaurant', plural: 'die Restaurants', en: 'restaurant', topic: 'Café' },
  { id: 'n050', level: 'A2', article: 'die', noun: 'Speisekarte', plural: 'die Speisekarten', en: 'menu', topic: 'Café' },
  { id: 'n051', level: 'A2', article: 'die', noun: 'Rechnung', plural: 'die Rechnungen', en: 'bill / invoice', topic: 'Café' },
  { id: 'n052', level: 'A2', article: 'der', noun: 'Kellner', plural: 'die Kellner', en: 'waiter', topic: 'Café' },
  { id: 'n053', level: 'A2', article: 'das', noun: 'Frühstück', plural: 'die Frühstücke', en: 'breakfast', topic: 'Food' },
  { id: 'n054', level: 'A2', article: 'das', noun: 'Mittagessen', plural: 'die Mittagessen', en: 'lunch', topic: 'Food' },
  { id: 'n055', level: 'A2', article: 'das', noun: 'Abendessen', plural: 'die Abendessen', en: 'dinner', topic: 'Food' },
  { id: 'n056', level: 'A2', article: 'der', noun: 'Termin', plural: 'die Termine', en: 'appointment', topic: 'Work' },
  { id: 'n057', level: 'A2', article: 'die', noun: 'Besprechung', plural: 'die Besprechungen', en: 'meeting', topic: 'Work' },
  { id: 'n058', level: 'A2', article: 'das', noun: 'Büro', plural: 'die Büros', en: 'office', topic: 'Work' },
  { id: 'n059', level: 'A2', article: 'der', noun: 'Kollege', plural: 'die Kollegen', en: 'colleague (m.)', topic: 'Work' },
  { id: 'n060', level: 'A2', article: 'die', noun: 'Kollegin', plural: 'die Kolleginnen', en: 'colleague (f.)', topic: 'Work' },
  { id: 'n061', level: 'A2', article: 'der', noun: 'Beruf', plural: 'die Berufe', en: 'profession', topic: 'Work' },
  { id: 'n062', level: 'A2', article: 'die', noun: 'Arbeit', plural: 'die Arbeiten', en: 'work', topic: 'Work' },
  { id: 'n063', level: 'A2', article: 'das', noun: 'Gespräch', plural: 'die Gespräche', en: 'conversation', topic: 'Small Talk' },
  { id: 'n064', level: 'A2', article: 'die', noun: 'Frage', plural: 'die Fragen', en: 'question', topic: 'Study' },
  { id: 'n065', level: 'A2', article: 'die', noun: 'Antwort', plural: 'die Antworten', en: 'answer', topic: 'Study' },
  { id: 'n066', level: 'A2', article: 'das', noun: 'Problem', plural: 'die Probleme', en: 'problem', topic: 'Work' },
  { id: 'n067', level: 'A2', article: 'die', noun: 'Lösung', plural: 'die Lösungen', en: 'solution', topic: 'Work' },
  { id: 'n068', level: 'A2', article: 'der', noun: 'Computer', plural: 'die Computer', en: 'computer', topic: 'Tech' },
  { id: 'n069', level: 'A2', article: 'der', noun: 'Bildschirm', plural: 'die Bildschirme', en: 'screen', topic: 'Tech' },
  { id: 'n070', level: 'A2', article: 'die', noun: 'Tastatur', plural: 'die Tastaturen', en: 'keyboard', topic: 'Tech' },
  { id: 'n071', level: 'A2', article: 'das', noun: 'Passwort', plural: 'die Passwörter', en: 'password', topic: 'Tech' },
  { id: 'n072', level: 'A2', article: 'die', noun: 'Nachricht', plural: 'die Nachrichten', en: 'message', topic: 'Daily' },
  { id: 'n073', level: 'A2', article: 'der', noun: 'Brief', plural: 'die Briefe', en: 'letter', topic: 'Daily' },
  { id: 'n074', level: 'A2', article: 'das', noun: 'Paket', plural: 'die Pakete', en: 'parcel', topic: 'Daily' },
  { id: 'n075', level: 'A2', article: 'der', noun: 'Supermarkt', plural: 'die Supermärkte', en: 'supermarket', topic: 'City' },
  { id: 'n076', level: 'A2', article: 'die', noun: 'Apotheke', plural: 'die Apotheken', en: 'pharmacy', topic: 'City' },
  { id: 'n077', level: 'A2', article: 'das', noun: 'Krankenhaus', plural: 'die Krankenhäuser', en: 'hospital', topic: 'City' },
  { id: 'n078', level: 'A2', article: 'der', noun: 'Arzt', plural: 'die Ärzte', en: 'doctor (m.)', topic: 'Health' },
  { id: 'n079', level: 'A2', article: 'die', noun: 'Gesundheit', plural: '– (sg.)', en: 'health', topic: 'Health' },
  { id: 'n080', level: 'A2', article: 'das', noun: 'Wetter', plural: '– (sg.)', en: 'weather', topic: 'Nature' },
  { id: 'n081', level: 'A2', article: 'der', noun: 'Regen', plural: 'die Regenfälle', en: 'rain', topic: 'Nature' },
  { id: 'n082', level: 'A2', article: 'die', noun: 'Sonne', plural: 'die Sonnen', en: 'sun', topic: 'Nature' },
  { id: 'n083', level: 'A2', article: 'der', noun: 'Wind', plural: 'die Winde', en: 'wind', topic: 'Nature' },
  { id: 'n084', level: 'A2', article: 'die', noun: 'Pause', plural: 'die Pausen', en: 'break', topic: 'Work' },

  // B1 (42)
  { id: 'n085', level: 'B1', article: 'die', noun: 'Erfahrung', plural: 'die Erfahrungen', en: 'experience', topic: 'Work' },
  { id: 'n086', level: 'B1', article: 'die', noun: 'Entscheidung', plural: 'die Entscheidungen', en: 'decision', topic: 'Work' },
  { id: 'n087', level: 'B1', article: 'das', noun: 'Ergebnis', plural: 'die Ergebnisse', en: 'result', topic: 'Work' },
  { id: 'n088', level: 'B1', article: 'der', noun: 'Unterschied', plural: 'die Unterschiede', en: 'difference', topic: 'Study' },
  { id: 'n089', level: 'B1', article: 'die', noun: 'Meinung', plural: 'die Meinungen', en: 'opinion', topic: 'Small Talk' },
  { id: 'n090', level: 'B1', article: 'der', noun: 'Vorschlag', plural: 'die Vorschläge', en: 'suggestion', topic: 'Work' },
  { id: 'n091', level: 'B1', article: 'die', noun: 'Vereinbarung', plural: 'die Vereinbarungen', en: 'agreement', topic: 'Work' },
  { id: 'n092', level: 'B1', article: 'die', noun: 'Verantwortung', plural: 'die Verantwortungen', en: 'responsibility', topic: 'Work' },
  { id: 'n093', level: 'B1', article: 'das', noun: 'Ziel', plural: 'die Ziele', en: 'goal', topic: 'Work' },
  { id: 'n094', level: 'B1', article: 'der', noun: 'Erfolg', plural: 'die Erfolge', en: 'success', topic: 'Work' },
  { id: 'n095', level: 'B1', article: 'die', noun: 'Herausforderung', plural: 'die Herausforderungen', en: 'challenge', topic: 'Work' },
  { id: 'n096', level: 'B1', article: 'die', noun: 'Entwicklung', plural: 'die Entwicklungen', en: 'development', topic: 'Tech' },
  { id: 'n097', level: 'B1', article: 'die', noun: 'Anwendung', plural: 'die Anwendungen', en: 'application', topic: 'Tech' },
  { id: 'n098', level: 'B1', article: 'das', noun: 'Netzwerk', plural: 'die Netzwerke', en: 'network', topic: 'Tech' },
  { id: 'n099', level: 'B1', article: 'die', noun: 'Sicherheit', plural: 'die Sicherheiten', en: 'security / safety', topic: 'Tech' },
  { id: 'n100', level: 'B1', article: 'der', noun: 'Datenschutz', plural: '– (sg.)', en: 'data privacy', topic: 'Tech' },
  { id: 'n101', level: 'B1', article: 'die', noun: 'Verbindung', plural: 'die Verbindungen', en: 'connection', topic: 'Tech' },
  { id: 'n102', level: 'B1', article: 'der', noun: 'Speicher', plural: 'die Speicher', en: 'memory / storage', topic: 'Tech' },
  { id: 'n103', level: 'B1', article: 'das', noun: 'Signal', plural: 'die Signale', en: 'signal', topic: 'Tech' },
  { id: 'n104', level: 'B1', article: 'die', noun: 'Frequenz', plural: 'die Frequenzen', en: 'frequency', topic: 'Tech' },
  { id: 'n105', level: 'B1', article: 'der', noun: 'Empfänger', plural: 'die Empfänger', en: 'receiver', topic: 'Tech' },
  { id: 'n106', level: 'B1', article: 'der', noun: 'Sender', plural: 'die Sender', en: 'transmitter', topic: 'Tech' },
  { id: 'n107', level: 'B1', article: 'das', noun: 'Mikrofon', plural: 'die Mikrofone', en: 'microphone', topic: 'Tech' },
  { id: 'n108', level: 'B1', article: 'die', noun: 'Kamera', plural: 'die Kameras', en: 'camera', topic: 'Tech' },
  { id: 'n109', level: 'B1', article: 'die', noun: 'Aussprache', plural: 'die Aussprachen', en: 'pronunciation', topic: 'Study' },
  { id: 'n110', level: 'B1', article: 'der', noun: 'Wortschatz', plural: 'die Wortschätze', en: 'vocabulary', topic: 'Study' },
  { id: 'n111', level: 'B1', article: 'die', noun: 'Grammatik', plural: 'die Grammatiken', en: 'grammar', topic: 'Study' },
  { id: 'n112', level: 'B1', article: 'der', noun: 'Fehler', plural: 'die Fehler', en: 'mistake / error', topic: 'Study' },
  { id: 'n113', level: 'B1', article: 'die', noun: 'Übung', plural: 'die Übungen', en: 'exercise / practice', topic: 'Study' },
  { id: 'n114', level: 'B1', article: 'das', noun: 'Vertrauen', plural: '– (sg.)', en: 'trust', topic: 'People' },
  { id: 'n115', level: 'B1', article: 'der', noun: 'Alltag', plural: 'die Alltage', en: 'everyday life', topic: 'Daily' },
  { id: 'n116', level: 'B1', article: 'die', noun: 'Gewohnheit', plural: 'die Gewohnheiten', en: 'habit', topic: 'Daily' },
  { id: 'n117', level: 'B1', article: 'die', noun: 'Umgebung', plural: 'die Umgebungen', en: 'surroundings / environment', topic: 'City' },
  { id: 'n118', level: 'B1', article: 'der', noun: 'Fahrplan', plural: 'die Fahrpläne', en: 'timetable', topic: 'Travel' },
  { id: 'n119', level: 'B1', article: 'die', noun: 'Verspätung', plural: 'die Verspätungen', en: 'delay', topic: 'Travel' },
  { id: 'n120', level: 'B1', article: 'der', noun: 'Vertrag', plural: 'die Verträge', en: 'contract', topic: 'Work' },
  { id: 'n121', level: 'B1', article: 'die', noun: 'Bewerbung', plural: 'die Bewerbungen', en: 'job application', topic: 'Work' },
  { id: 'n122', level: 'B1', article: 'das', noun: 'Gehalt', plural: 'die Gehälter', en: 'salary', topic: 'Work' },
  { id: 'n123', level: 'B1', article: 'der', noun: 'Vergleich', plural: 'die Vergleiche', en: 'comparison', topic: 'Study' },
  { id: 'n124', level: 'B1', article: 'die', noun: 'Bedeutung', plural: 'die Bedeutungen', en: 'meaning', topic: 'Study' },
  { id: 'n125', level: 'B1', article: 'das', noun: 'Wissen', plural: '– (sg.)', en: 'knowledge', topic: 'Study' },
  { id: 'n126', level: 'B1', article: 'der', noun: 'Eindruck', plural: 'die Eindrücke', en: 'impression', topic: 'People' },
];

/**
 * 14 Day-1 survival basics + 44 A1/A2/B1 essential verbs & phrases with phonetic syllable hints
 */
export const GERMAN_PHRASES: readonly GermanPhrase[] = [
  { id: 'd01', level: 'DAY1', de: 'Hallo!', en: 'Hello!', phonetic: 'HAH-loh', category: 'Day 1' },
  { id: 'd02', level: 'DAY1', de: 'Danke schön!', en: 'Thank you very much!', phonetic: 'DAHN-ke shön', category: 'Day 1' },
  { id: 'd03', level: 'DAY1', de: 'Bitte.', en: 'Please / You’re welcome.', phonetic: 'BIT-te', category: 'Day 1' },
  { id: 'd04', level: 'DAY1', de: 'Entschuldigung.', en: 'Excuse me / Sorry.', phonetic: 'ent-SHOOL-di-goong', category: 'Day 1' },
  { id: 'd05', level: 'DAY1', de: 'Ja, genau.', en: 'Yes, exactly.', phonetic: 'yah, ge-NOW', category: 'Day 1' },
  { id: 'd06', level: 'DAY1', de: 'Nein, danke.', en: 'No, thank you.', phonetic: 'nyne, DAHN-ke', category: 'Day 1' },
  { id: 'd07', level: 'DAY1', de: 'Ich heiße Ash.', en: 'My name is Ash.', phonetic: 'ikh HYS-se Ash', category: 'Day 1' },
  { id: 'd08', level: 'DAY1', de: 'Wie geht’s?', en: 'How’s it going?', phonetic: 'vee gayts', category: 'Day 1' },
  { id: 'd09', level: 'DAY1', de: 'Gut, und dir?', en: 'Good, and you?', phonetic: 'goot, oont deer', category: 'Day 1' },
  { id: 'd10', level: 'DAY1', de: 'Ich verstehe nicht.', en: 'I don’t understand.', phonetic: 'ikh fer-SHTAY-e nikht', category: 'Day 1' },
  { id: 'd11', level: 'DAY1', de: 'Langsamer, bitte.', en: 'Slower, please.', phonetic: 'LAHNG-zah-mer, BIT-te', category: 'Day 1' },
  { id: 'd12', level: 'DAY1', de: 'Sprechen Sie Englisch?', en: 'Do you speak English?', phonetic: 'SHPREKH-en zee ENG-lish', category: 'Day 1' },
  { id: 'd13', level: 'DAY1', de: 'Ein Wasser, bitte.', en: 'One water, please.', phonetic: 'yne VAHS-ser, BIT-te', category: 'Day 1' },
  { id: 'd14', level: 'DAY1', de: 'Tschüss! Bis bald!', en: 'Bye! See you soon!', phonetic: 'chüss! bis bahlt', category: 'Day 1' },
  { id: 'p01', level: 'A1', de: 'Guten Morgen, wie geht es dir?', en: 'Good morning, how are you?', phonetic: 'GOO-ten MOR-gen, vee GAYT es deer', category: 'Greeting' },
  { id: 'p02', level: 'A1', de: 'Mir geht es gut, danke.', en: 'I am doing well, thanks.', phonetic: 'meer gayt es goot, DAHN-ke', category: 'Greeting' },
  { id: 'p03', level: 'A1', de: 'Ich hätte gern einen Kaffee.', en: 'I would like a coffee, please.', phonetic: 'ikh HET-te gern EYE-nen KAH-fay', category: 'Café' },
  { id: 'p04', level: 'A1', de: 'Die Rechnung, bitte.', en: 'The bill, please.', phonetic: 'dee REKH-noong, BIT-te', category: 'Café' },
  { id: 'p05', level: 'A1', de: 'Entschuldigung, ich habe eine Frage.', en: 'Excuse me, I have a question.', phonetic: 'ent-SHOOL-di-goong, ikh HAH-be EYE-ne FRAH-ge', category: 'Everyday' },
  { id: 'p06', level: 'A1', de: 'Können Sie das bitte wiederholen?', en: 'Could you please repeat that?', phonetic: 'KÖR-nen zee dahs BIT-te vee-der-HOH-len', category: 'Everyday' },
  { id: 'p07', level: 'A1', de: 'Ich verstehe nur ein bisschen Deutsch.', en: 'I only understand a little German.', phonetic: 'ikh fer-SHTAY-e noor eyn BIS-khen doych', category: 'Study' },
  { id: 'p08', level: 'A1', de: 'Wo ist der nächste Bahnhof?', en: 'Where is the nearest train station?', phonetic: 'voh ist der NEKH-ste BAHN-hohf', category: 'Travel' },
  { id: 'p09', level: 'A1', de: 'Ich brauche eine Fahrkarte nach Berlin.', en: 'I need a ticket to Berlin.', phonetic: 'ikh BROW-khe EYE-ne FAHR-kar-te nahkh ber-LEEN', category: 'Travel' },
  { id: 'p10', level: 'A1', de: 'Wie viel kostet das?', en: 'How much does that cost?', phonetic: 'vee feel KOS-tet dahs', category: 'Shopping' },
  { id: 'p11', level: 'A1', de: 'Kann ich mit Karte bezahlen?', en: 'Can I pay by card?', phonetic: 'kahn ikh mit KAR-te be-TSAH-len', category: 'Shopping' },
  { id: 'p12', level: 'A1', de: 'Sprechen Sie bitte etwas langsamer.', en: 'Please speak a little more slowly.', phonetic: 'SHPREKH-en zee BIT-te ET-vahs LAHNG-zah-mer', category: 'Study' },
  { id: 'p13', level: 'A1', de: 'Ich wohne seit zwei Jahren hier.', en: 'I have been living here for two years.', phonetic: 'ikh VOH-ne zyte tsvy YAH-ren heer', category: 'Small Talk' },
  { id: 'p14', level: 'A1', de: 'Kein Problem, alles gut.', en: 'No problem, all good.', phonetic: 'kyne pro-BLAYM, AH-les goot', category: 'Everyday' },

  { id: 'p15', level: 'A2', de: 'Wann fährt der nächste Zug ab?', en: 'When does the next train depart?', phonetic: 'vahn fert der NEKH-ste tsook ahp', category: 'Travel' },
  { id: 'p16', level: 'A2', de: 'Hat der Zug heute Verspätung?', en: 'Is the train delayed today?', phonetic: 'haht der tsook HOY-te fer-SHPAY-toong', category: 'Travel' },
  { id: 'p17', level: 'A2', de: 'Ich möchte einen Tisch für zwei Personen reservieren.', en: 'I would like to book a table for two.', phonetic: 'ikh MÖRKH-te EYE-nen tish für tsvy per-ZOH-nen re-zer-VEE-ren', category: 'Café' },
  { id: 'p18', level: 'A2', de: 'Was können Sie mir heute empfehlen?', en: 'What can you recommend to me today?', phonetic: 'vahs KÖR-nen zee meer HOY-te emp-FAY-len', category: 'Café' },
  { id: 'p19', level: 'A2', de: 'Ich bin gleich zurück im Raum.', en: 'I will be right back in the room.', phonetic: 'ikh bin glykh tsoo-RÜK im rowm', category: 'Work' },
  { id: 'p20', level: 'A2', de: 'Können wir den Termin auf morgen verschieben?', en: 'Can we move the appointment to tomorrow?', phonetic: 'KÖR-nen veer dayn ter-MEEN owf MOR-gen fer-SHEE-ben', category: 'Work' },
  { id: 'p21', level: 'A2', de: 'Hörst du mich klar und deutlich?', en: 'Can you hear me loud and clear?', phonetic: 'hörst doo mikh klahr oont DOYT-likh', category: 'Tech' },
  { id: 'p22', level: 'A2', de: 'Die Verbindung ist gerade etwas schwach.', en: 'The connection is a bit weak right now.', phonetic: 'dee fer-BIN-doong ist ge-RAH-de ET-vahs shvahkh', category: 'Tech' },
  { id: 'p23', level: 'A2', de: 'Ich schicke dir den Code im Chat.', en: 'I am sending you the code in chat.', phonetic: 'ikh SHIK-ke deer dayn kohd im chet', category: 'Tech' },
  { id: 'p24', level: 'A2', de: 'Es freut mich sehr, dich kennenzulernen.', en: 'Very nice to meet you.', phonetic: 'es froyt mikh zayr, dikh KEN-nen-tsoo-ler-nen', category: 'Small Talk' },
  { id: 'p25', level: 'A2', de: 'Was machst du am Wochenende gern?', en: 'What do you like doing on the weekend?', phonetic: 'vahs mahkhst doo ahm VOH-khen-en-de gern', category: 'Small Talk' },
  { id: 'p26', level: 'A2', de: 'Das klingt nach einem guten Plan.', en: 'That sounds like a good plan.', phonetic: 'dahs klingkt nahkh EYE-nem GOO-ten plahn', category: 'Everyday' },
  { id: 'p27', level: 'A2', de: 'Ich lerne jeden Tag zwanzig Minuten Deutsch.', en: 'I study German for twenty minutes every day.', phonetic: 'ikh LER-ne YAY-den tahk TSVAHN-tsikh mi-NOO-ten doych', category: 'Study' },
  { id: 'p28', level: 'A2', de: 'Wie schreibt man dieses Wort genau?', en: 'How exactly do you spell this word?', phonetic: 'vee shrybt mahn DEE-zes vort ge-NOW', category: 'Study' },
  { id: 'p29', level: 'A2', de: 'Ich habe mein Passwort vergessen.', en: 'I forgot my password.', phonetic: 'ikh HAH-be myn PAHS-vort fer-GES-sen', category: 'Tech' },
  { id: 'p30', level: 'A2', de: 'Lass uns eine kurze Pause machen.', en: 'Let us take a short break.', phonetic: 'lahs oons EYE-ne KOOR-tse POW-ze MAH-khen', category: 'Work' },

  { id: 'p31', level: 'B1', de: 'Meiner Meinung nach sollten wir das zuerst testen.', en: 'In my opinion, we should test that first.', phonetic: 'MY-ner MY-noong nahkh ZOL-ten veer dahs tsoo-ERST TES-ten', category: 'Work' },
  { id: 'p32', level: 'B1', de: 'Ich stimme dir vollkommen zu.', en: 'I completely agree with you.', phonetic: 'ikh SHTIM-me deer FOL-kom-men tsoo', category: 'Discussion' },
  { id: 'p33', level: 'B1', de: 'Einerseits ist es praktisch, andererseits auch teuer.', en: 'On one hand it is practical, on the other hand expensive.', phonetic: 'EY-ner-zyts ist es PRAHK-tish, AHN-de-rer-zyts owkh TOY-er', category: 'Discussion' },
  { id: 'p34', level: 'B1', de: 'Könntest du deinen Vorschlag näher erklären?', en: 'Could you explain your suggestion in more detail?', phonetic: 'KÖN-test doo DY-nen FOR-shlahk NAY-er er-KLAY-ren', category: 'Work' },
  { id: 'p35', level: 'B1', de: 'Es hängt davon ab, wie viel Zeit wir haben.', en: 'It depends on how much time we have.', phonetic: 'es hengt da-FON ahp, vee feel tsyt veer HAH-ben', category: 'Everyday' },
  { id: 'p36', level: 'B1', de: 'Wir legen großen Wert auf Datenschutz.', en: 'We place great value on data privacy.', phonetic: 'veer LAY-gen GROH-sen vayrt owf DAH-ten-shoots', category: 'Tech' },
  { id: 'p37', level: 'B1', de: 'Die Software funktioniert direkt ohne Konto.', en: 'The software works directly without an account.', phonetic: 'dee ZOF-tver foongk-tsyo-NEERT di-REKT OH-ne KON-toh', category: 'Tech' },
  { id: 'p38', level: 'B1', de: 'Nach meiner Erfahrung lernt man am besten im Gespräch.', en: 'In my experience, one learns best in conversation.', phonetic: 'nahkh MY-ner er-FAH-roong lernt mahn ahm BES-ten im ge-SHPREKH', category: 'Study' },
  { id: 'p39', level: 'B1', de: 'Ich gewöhne mich langsam an den neuen Alltag.', en: 'I am slowly getting used to the new daily routine.', phonetic: 'ikh ge-VÖH-ne mikh LAHNG-zahm ahn dayn NOY-en AHL-tahk', category: 'Daily' },
  { id: 'p40', level: 'B1', de: 'Trotz der Verspätung haben wir den Anschluss erreicht.', en: 'Despite the delay, we caught the connection.', phonetic: 'trots der fer-SHPAY-toong HAH-ben veer dayn AHN-shloos er-RYKHT', category: 'Travel' },
  { id: 'p41', level: 'B1', de: 'Lass uns die Ergebnisse gemeinsam vergleichen.', en: 'Let us compare the results together.', phonetic: 'lahs oons dee er-GAYB-nis-se ge-MYN-zahm fer-GLY-khen', category: 'Work' },
  { id: 'p42', level: 'B1', de: 'Kannst du das bitte noch einmal langsamer aussprechen?', en: 'Could you pronounce that one more time more slowly?', phonetic: 'kahnst doo dahs BIT-te nokh EYN-mahl LAHNG-zah-mer OWS-shprekh-en', category: 'Study' },
  { id: 'p43', level: 'B1', de: 'Das Signal wird verschlüsselt übertragen.', en: 'The signal is transmitted encrypted.', phonetic: 'dahs zig-NAHL veert fer-SHLÜS-selt ü-ber-TRAH-gen', category: 'Tech' },
  { id: 'p44', level: 'B1', de: 'Ich freue mich auf unser nächstes Gespräch.', en: 'I look forward to our next conversation.', phonetic: 'ikh FROY-e mikh owf OON-zer NEKH-stes ge-SHPREKH', category: 'Small Talk' },
];

/**
 * 22 Live Speaking Prompt Cards for Voice Calls (Café, Travel, Work, Small Talk, Tech)
 */
export const GERMAN_PROMPTS: readonly GermanPromptCard[] = [
  {
    id: 'c01',
    level: 'A1',
    topic: 'Café',
    promptDe: 'Bestelle deinen Lieblingskaffee und ein Stück Kuchen auf Deutsch.',
    promptEn: 'Order your favorite coffee and a slice of cake in German.',
    starterDe: 'Hallo! Ich hätte gern einen Cappuccino mit Hafermilch und…',
    vocab: [
      { de: 'bestellen', en: 'to order' },
      { de: 'die Hafermilch', en: 'oat milk' },
      { de: 'zum Mitnehmen', en: 'to take away' },
      { de: 'getrennt zahlen', en: 'pay separately' },
    ],
  },
  {
    id: 'c02',
    level: 'A2',
    topic: 'Café',
    promptDe: 'Du bekommst das falsche Getränk im Café. Wie fragst du höflich nach?',
    promptEn: 'You receive the wrong drink at a café. How do you ask politely?',
    starterDe: 'Entschuldigung, ich glaube, hier gab es eine kleine Verwechslung…',
    vocab: [
      { de: 'höflich', en: 'polite' },
      { de: 'die Verwechslung', en: 'mix-up' },
      { de: 'tauschen', en: 'to swap' },
      { de: 'kein Problem', en: 'no problem' },
    ],
  },
  {
    id: 'c03',
    level: 'A1',
    topic: 'Café',
    promptDe: 'Was isst und trinkst du am liebsten zum Frühstück?',
    promptEn: 'What do you like eating and drinking most for breakfast?',
    starterDe: 'Am Wochenende frühstücke ich meistens um neun Uhr. Ich mag…',
    vocab: [
      { de: 'das Brötchen', en: 'bread roll' },
      { de: 'die Marmelade', en: 'jam' },
      { de: 'frisch', en: 'fresh' },
      { de: 'selten', en: 'rarely' },
    ],
  },
  {
    id: 'c04',
    level: 'B1',
    topic: 'Café',
    promptDe: 'Vergleiche die Café-Kultur in Deutschland mit deinem Heimatland.',
    promptEn: 'Compare café culture in Germany with your home country.',
    starterDe: 'Bei uns trinkt man Kaffee oft sehr schnell, während man hier…',
    vocab: [
      { de: 'die Gemütlichkeit', en: 'coziness' },
      { de: 'das Trinkgeld', en: 'tip' },
      { de: 'der Unterschied', en: 'difference' },
      { de: 'aufrunden', en: 'to round up' },
    ],
  },
  {
    id: 'c05',
    level: 'A1',
    topic: 'Travel',
    promptDe: 'Frage am Bahnhof nach dem richtigen Gleis und der Abfahrtszeit.',
    promptEn: 'Ask at the station for the right platform and departure time.',
    starterDe: 'Entschuldigen Sie, von welchem Gleis fährt der ICE nach München?',
    vocab: [
      { de: 'das Gleis', en: 'platform / track' },
      { de: 'umsteigen', en: 'to transfer' },
      { de: 'pünktlich', en: 'on time' },
      { de: 'die Abfahrt', en: 'departure' },
    ],
  },
  {
    id: 'c06',
    level: 'A2',
    topic: 'Travel',
    promptDe: 'Beschreibe deine letzte Reise: Wohin bist du gefahren und was hat dir gefallen?',
    promptEn: 'Describe your last trip: where did you go and what did you enjoy?',
    starterDe: 'Letzten Sommer bin ich mit dem Zug nach Hamburg gefahren…',
    vocab: [
      { de: 'übernachten', en: 'to stay overnight' },
      { de: 'die Sehenswürdigkeit', en: 'sight / attraction' },
      { de: 'unterwegs', en: 'on the way' },
      { de: 'unvergesslich', en: 'unforgettable' },
    ],
  },
  {
    id: 'c07',
    level: 'A2',
    topic: 'Travel',
    promptDe: 'Dein Koffer ist am Flughafen verspätet angekommen. Erkläre die Situation am Schalter.',
    promptEn: 'Your suitcase arrived late at the airport. Explain the situation at the desk.',
    starterDe: 'Guten Tag, mein Flug ist gerade gelandet, aber mein Gepäck fehlt…',
    vocab: [
      { de: 'das Gepäck', en: 'luggage' },
      { de: 'der Schalter', en: 'counter / desk' },
      { de: 'ausfüllen', en: 'to fill out' },
      { de: 'erreichen', en: 'to reach' },
    ],
  },
  {
    id: 'c08',
    level: 'B1',
    topic: 'Travel',
    promptDe: 'Fährst du lieber mit dem Zug oder fliegst du lieber? Begründe kurz.',
    promptEn: 'Do you prefer taking the train or flying? Give a short reason.',
    starterDe: 'Auf kürzeren Strecken nehme ich eindeutig den Zug, weil…',
    vocab: [
      { de: 'die Strecke', en: 'route / distance' },
      { de: 'bequem', en: 'comfortable' },
      { de: 'die Umwelt', en: 'environment' },
      { de: 'zuverlässig', en: 'reliable' },
    ],
  },
  {
    id: 'c09',
    level: 'A1',
    topic: 'Work',
    promptDe: 'Stelle dich einem neuen Team vor: Name, Rolle und woran du gerade arbeitest.',
    promptEn: 'Introduce yourself to a new team: name, role, and what you work on.',
    starterDe: 'Hallo zusammen! Ich arbeite als Produktentwickler und kümmere mich um…',
    vocab: [
      { de: 'die Aufgabe', en: 'task' },
      { de: 'zusammenarbeiten', en: 'to collaborate' },
      { de: 'verantwortlich', en: 'responsible' },
      { de: 'das Team', en: 'team' },
    ],
  },
  {
    id: 'c10',
    level: 'A2',
    topic: 'Work',
    promptDe: 'Beschreibe deinen typischen Arbeitstag zwischen Fokuszeit und Meetings.',
    promptEn: 'Describe your typical workday between focus blocks and meetings.',
    starterDe: 'Vormittags brauche ich Ruhe für tiefe Arbeit, und nachmittags…',
    vocab: [
      { de: 'der Zeitplan', en: 'schedule' },
      { de: 'die Besprechung', en: 'meeting' },
      { de: 'erledigen', en: 'to complete' },
      { de: 'die Pause', en: 'break' },
    ],
  },
  {
    id: 'c11',
    level: 'B1',
    topic: 'Work',
    promptDe: 'Schlage eine Verbesserung für eure täglichen Stand-up-Calls vor.',
    promptEn: 'Propose an improvement for your daily stand-up calls.',
    starterDe: 'Mir ist aufgefallen, dass wir viel Zeit sparen könnten, wenn wir…',
    vocab: [
      { de: 'vorschlagen', en: 'to suggest' },
      { de: 'effizient', en: 'efficient' },
      { de: 'zusammenfassen', en: 'to summarize' },
      { de: 'klären', en: 'to clarify' },
    ],
  },
  {
    id: 'c12',
    level: 'B1',
    topic: 'Work',
    promptDe: 'Homeoffice oder Büro: Welche Mischung funktioniert für dich am besten?',
    promptEn: 'Remote work or office: which mix works best for you?',
    starterDe: 'Für mich ist ein hybrides Modell ideal, denn zu Hause…',
    vocab: [
      { de: 'konzentriert', en: 'focused' },
      { de: 'der Austausch', en: 'exchange' },
      { de: 'pendeln', en: 'to commute' },
      { de: 'flexibel', en: 'flexible' },
    ],
  },
  {
    id: 'c13',
    level: 'A1',
    topic: 'Small Talk',
    promptDe: 'Sprich kurz über das Wetter heute und was du danach vorhast.',
    promptEn: 'Talk briefly about today’s weather and what you plan next.',
    starterDe: 'Heute ist es etwas kühl, aber nachher möchte ich noch spazieren gehen…',
    vocab: [
      { de: 'spazieren gehen', en: 'to go for a walk' },
      { de: 'sonnig', en: 'sunny' },
      { de: 'bewölkt', en: 'cloudy' },
      { de: 'vorhaben', en: 'to plan to' },
    ],
  },
  {
    id: 'c14',
    level: 'A2',
    topic: 'Small Talk',
    promptDe: 'Welchen Film, welches Buch oder welchen Podcast empfiehlst du gerade?',
    promptEn: 'Which film, book, or podcast are you recommending right now?',
    starterDe: 'Vor kurzem habe ich eine wirklich spannende Dokumentation gesehen…',
    vocab: [
      { de: 'spannend', en: 'exciting' },
      { de: 'empfehlen', en: 'to recommend' },
      { de: 'handeln von', en: 'to be about' },
      { de: 'der Tipp', en: 'tip / recommendation' },
    ],
  },
  {
    id: 'c15',
    level: 'A2',
    topic: 'Small Talk',
    promptDe: 'Was kochst du am liebsten, wenn Freunde zu Besuch kommen?',
    promptEn: 'What do you love cooking most when friends come over?',
    starterDe: 'Wenn Besuch kommt, mache ich oft ein schnelles Curry oder…',
    vocab: [
      { de: 'kochen', en: 'to cook' },
      { de: 'der Gast', en: 'guest' },
      { de: 'lecker', en: 'delicious' },
      { de: 'gemeinsam', en: 'together' },
    ],
  },
  {
    id: 'c16',
    level: 'B1',
    topic: 'Small Talk',
    promptDe: 'Warum lernst du gerade Deutsch und welches Wort magst du besonders?',
    promptEn: 'Why are you learning German right now and which word do you like?',
    starterDe: 'Ich lerne Deutsch, weil ich bald reisen möchte. Mein Lieblingswort ist…',
    vocab: [
      { de: 'die Motivation', en: 'motivation' },
      { de: 'fließend', en: 'fluent' },
      { de: 'die Redewendung', en: 'idiom' },
      { de: 'ausprobieren', en: 'to try out' },
    ],
  },
  {
    id: 'c17',
    level: 'B1',
    topic: 'Small Talk',
    promptDe: 'Wie entspannst du dich nach einem langen Bildschirm-Tag?',
    promptEn: 'How do you unwind after a long day of screens?',
    starterDe: 'Am Abend schalte ich die Benachrichtigungen aus und…',
    vocab: [
      { de: 'abschalten', en: 'to switch off / unwind' },
      { de: 'spüren', en: 'to feel' },
      { de: 'die Ruhe', en: 'calm / quiet' },
      { de: 'ausgleichen', en: 'to balance out' },
    ],
  },
  {
    id: 'c18',
    level: 'A2',
    topic: 'Tech',
    promptDe: 'Prüfe gemeinsam mit deinem Partner Ton und Bild in diesem Anruf auf Deutsch.',
    promptEn: 'Check audio and video together with your call partner in German.',
    starterDe: 'Test eins, zwei — hörst du meine Stimme ohne Echo?',
    vocab: [
      { de: 'der Ton', en: 'audio / sound' },
      { de: 'stummschalten', en: 'to mute' },
      { de: 'teilen', en: 'to share' },
      { de: 'deutlich', en: 'clear' },
    ],
  },
  {
    id: 'c19',
    level: 'B1',
    topic: 'Tech',
    promptDe: 'Warum sind kleine Räume mit 4-stelligem Code oft praktischer als lange Links?',
    promptEn: 'Why are compact rooms with a 4-digit code often handier than long links?',
    starterDe: 'Ein kurzer Code lässt sich leicht vorlesen, besonders wenn…',
    vocab: [
      { de: 'vorlesen', en: 'to read aloud' },
      { de: 'sofort', en: 'immediately' },
      { de: 'verschlüsselt', en: 'encrypted' },
      { de: 'vermeiden', en: 'to avoid' },
    ],
  },
  {
    id: 'c20',
    level: 'B1',
    topic: 'Tech',
    promptDe: 'Welche Hardware oder Software nutzt du jeden Tag am liebsten?',
    promptEn: 'Which piece of hardware or software do you love using every day?',
    starterDe: 'Ich schätze Werkzeuge, die schnell starten und ruhig bleiben…',
    vocab: [
      { de: 'das Werkzeug', en: 'tool' },
      { de: 'die Latenz', en: 'latency' },
      { de: 'aufbauen', en: 'to build / set up' },
      { de: 'minimalistisch', en: 'minimalist' },
    ],
  },
  {
    id: 'c21',
    level: 'A2',
    topic: 'Tech',
    promptDe: 'Erkläre auf Deutsch, wie man ein Problem Schritt für Schritt debuggt.',
    promptEn: 'Explain in German how to debug an issue step by step.',
    starterDe: 'Zuerst schaue ich in die Konsole, und danach prüfe ich…',
    vocab: [
      { de: 'überprüfen', en: 'to check' },
      { de: 'die Ursache', en: 'root cause' },
      { de: 'reproduzieren', en: 'to reproduce' },
      { de: 'beheben', en: 'to fix' },
    ],
  },
  {
    id: 'c22',
    level: 'B1',
    topic: 'Tech',
    promptDe: 'Wie balanciert gute Technik Geschwindigkeit, Sicherheit und Bedienbarkeit?',
    promptEn: 'How does good technology balance speed, security, and usability?',
    starterDe: 'Gutes Design versteckt Komplexität, ohne die Kontrolle wegzunehmen…',
    vocab: [
      { de: 'die Geschwindigkeit', en: 'speed' },
      { de: 'die Kontrolle', en: 'control' },
      { de: 'zuverlässig', en: 'reliable' },
      { de: 'benutzerfreundlich', en: 'user-friendly' },
    ],
  },
];

export const GERMAN_SOUND_GUIDE: ReadonlyArray<{ symbol: string; sound: string; example: string }> = [
  { symbol: 'ei', sound: 'Sounds like "eye"', example: 'mein (my), eins (one)' },
  { symbol: 'ie', sound: 'Long "ee" as in see', example: 'wie (how), vier (four)' },
  { symbol: 'w', sound: 'Sounds like English "v"', example: 'Wasser (VAHS-ser)' },
  { symbol: 'v', sound: 'Usually sounds like "f"', example: 'viel (feel), Vater' },
  { symbol: 'z', sound: 'Sharp "ts" as in cats', example: 'Zug (tsook), zwei (tsvy)' },
  { symbol: 'sch / sp / st', sound: '"sh", "shp", "sht" at word start', example: 'Straße (SHTRAH-se)' },
  { symbol: 'ä / ö / ü', sound: 'ae / rounded "er" / "oo"+ee', example: 'Käse, schön, Tür' },
  { symbol: 'ß', sound: 'Sharp "ss" (never z)', example: 'Straße, heißen' },
];

export const ARTICLE_RULES: ReadonlyArray<{ article: Article; rule: string; examples: string }> = [
  { article: 'der', rule: 'Times of day, weather, & most -er/-ig/-ling nouns', examples: 'der Morgen, der Regen, der Computer' },
  { article: 'die', rule: 'Endings -ung, -heit, -keit, -schaft, -tion, & ~90% of -e', examples: 'die Rechnung, die Freiheit, die Straße' },
  { article: 'das', rule: 'Endings -chen, -lein, -ment, & infinitive nouns', examples: 'das Brötchen, das Essen, das Signal' },
];

export function explainArticle(n: GermanNoun): string {
  const lower = n.noun.toLowerCase();
  if (lower.endsWith('ung') || lower.endsWith('heit') || lower.endsWith('keit')) {
    return 'Rule: Nouns ending in -ung, -heit, or -keit are always "die".';
  }
  if (lower.endsWith('chen') || lower.endsWith('lein')) {
    return 'Rule: Diminutives ending in -chen / -lein are always "das".';
  }
  if (n.article === 'der' && (n.topic === 'Time' || n.topic === 'Nature')) {
    return 'Rule: Times of day and weather phenomena are almost always "der".';
  }
  if (n.article === 'der' && lower.endsWith('er')) {
    return 'Hint: Many nouns ending in -er (tools, roles) take "der".';
  }
  if (n.article === 'die' && lower.endsWith('e')) {
    return 'Hint: About 90% of German nouns ending in -e take "die".';
  }
  if (n.article === 'die' && lower.endsWith('in')) {
    return 'Rule: Female person/role nouns ending in -in are always "die".';
  }
  return `Tip: Always learn "${n.article} ${n.noun}" together as one chunk.`;
}

export const TOPIC_ROLEPLAYS: Record<PromptTopic, readonly DialogueTurn[]> = {
  Café: [
    { speaker: 'A', de: 'Hallo! Ein Kaffee, bitte.', phonetic: 'HAH-loh! yne KAH-fay, BIT-te.', en: 'Hello! One coffee, please.' },
    { speaker: 'B', de: 'Gern! Mit Milch?', phonetic: 'gern! mit milkh?', en: 'Gladly! With milk?' },
    { speaker: 'A', de: 'Ja, bitte. Wie viel kostet das?', phonetic: 'yah, BIT-te. vee feel KOS-tet dahs?', en: 'Yes, please. How much does that cost?' },
    { speaker: 'B', de: 'Drei Euro. Hier, bitte!', phonetic: 'dry OY-roh. heer, BIT-te!', en: 'Three euros. Here you go!' },
  ],
  Travel: [
    { speaker: 'A', de: 'Entschuldigung, wo ist der Bahnhof?', phonetic: 'ent-SHOOL-di-goong, voh ist der BAHN-hohf?', en: 'Excuse me, where is the train station?' },
    { speaker: 'B', de: 'Geradeaus und dann links.', phonetic: 'ge-RAH-de-ows oont dahn linkz.', en: 'Straight ahead and then left.' },
    { speaker: 'A', de: 'Fährt der Zug pünktlich?', phonetic: 'fert der tsook PÜNKT-likh?', en: 'Is the train departing on time?' },
    { speaker: 'B', de: 'Ja, auf Gleis vier. Gute Reise!', phonetic: 'yah, owf glys feer. GOO-te RY-ze!', en: 'Yes, on platform four. Have a good trip!' },
  ],
  Work: [
    { speaker: 'A', de: 'Guten Morgen! Wie geht’s heute?', phonetic: 'GOO-ten MOR-gen! vee gayts HOY-te?', en: 'Good morning! How are you today?' },
    { speaker: 'B', de: 'Gut, danke! Hast du kurz Zeit?', phonetic: 'goot, DAHN-ke! hahst doo koorts tsyt?', en: 'Good, thanks! Do you have a quick moment?' },
    { speaker: 'A', de: 'Ja, klar. Worum geht es?', phonetic: 'yah, klahr. vo-ROOM gayt es?', en: 'Yes, sure. What is it about?' },
    { speaker: 'B', de: 'Lass uns den Plan testen.', phonetic: 'lahs oons dayn plahn TES-ten.', en: 'Let us test the plan.' },
  ],
  'Small Talk': [
    { speaker: 'A', de: 'Hallo! Ich heiße Ash. Und du?', phonetic: 'HAH-loh! ikh HYS-se Ash. oont doo?', en: 'Hello! My name is Ash. And you?' },
    { speaker: 'B', de: 'Freut mich! Ich lerne Deutsch.', phonetic: 'froyt mikh! ikh LER-ne doych.', en: 'Nice to meet you! I am learning German.' },
    { speaker: 'A', de: 'Super! Wie findest du das Wetter?', phonetic: 'ZOO-per! vee FIN-dest doo dahs VET-ter?', en: 'Awesome! How do you like the weather?' },
    { speaker: 'B', de: 'Heute scheint die Sonne!', phonetic: 'HOY-te shynt dee ZON-ne!', en: 'The sun is shining today!' },
  ],
  Tech: [
    { speaker: 'A', de: 'Hörst du mich klar?', phonetic: 'hörst doo mikh klahr?', en: 'Can you hear me clearly?' },
    { speaker: 'B', de: 'Ja, dein Mikrofon ist super.', phonetic: 'yah, dyne mee-kro-FOHN ist ZOO-per.', en: 'Yes, your microphone is great.' },
    { speaker: 'A', de: 'Ich schicke dir den Code.', phonetic: 'ikh SHIK-ke deer dayn kohd.', en: 'I am sending you the code.' },
    { speaker: 'B', de: 'Perfekt, die Verbindung steht!', phonetic: 'per-FEKT, dee fer-BIN-doong shtayt!', en: 'Perfect, the connection is up!' },
  ],
};
