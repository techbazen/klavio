/**
 * Error thrown by every importer for problems the user should see (bad/empty/unsupported files).
 * Carries a friendly Dutch and English message; `message` is the English text for logs.
 */
export class ImportError extends Error {
  readonly messageNl: string;
  readonly messageEn: string;

  constructor(messageNl: string, messageEn: string, options?: { cause?: unknown }) {
    super(messageEn);
    this.name = 'ImportError';
    this.messageNl = messageNl;
    this.messageEn = messageEn;
    if (options && 'cause' in options) {
      // Assigned manually so this also works where the ES2022 Error options are not supported.
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  /** Message in the requested UI language. */
  localized(lang: 'nl' | 'en'): string {
    return lang === 'nl' ? this.messageNl : this.messageEn;
  }
}

export function isImportError(e: unknown): e is ImportError {
  return e instanceof ImportError;
}

/** Ready-made errors shared by the importers. */
export const ImportErrors = {
  empty: () => new ImportError('Het bestand is leeg.', 'The file is empty.'),
  tooLarge: (mb: number) =>
    new ImportError(
      `Het bestand is te groot (meer dan ${mb} MB).`,
      `The file is too large (more than ${mb} MB).`,
    ),
  unknownFormat: () =>
    new ImportError(
      'Dit bestandstype wordt niet herkend. Gebruik een MIDI-bestand (.mid), MusicXML (.musicxml, .xml, .mxl) of ABC-notatie (.abc).',
      'This file type is not recognised. Use a MIDI file (.mid), MusicXML (.musicxml, .xml, .mxl) or ABC notation (.abc).',
    ),
  noNotes: () =>
    new ImportError(
      'Er zijn geen speelbare noten gevonden in dit bestand.',
      'No playable notes were found in this file.',
    ),
  corruptMidi: (cause?: unknown) =>
    new ImportError(
      'Het MIDI-bestand is beschadigd of kan niet worden gelezen.',
      'The MIDI file is damaged or cannot be read.',
      { cause },
    ),
  smpteMidi: () =>
    new ImportError(
      'Dit MIDI-bestand gebruikt SMPTE-tijdcode; dat wordt niet ondersteund.',
      'This MIDI file uses SMPTE time code, which is not supported.',
    ),
  invalidXml: (cause?: unknown) =>
    new ImportError(
      'Het MusicXML-bestand bevat ongeldige XML en kan niet worden gelezen.',
      'The MusicXML file contains invalid XML and cannot be read.',
      { cause },
    ),
  notMusicXml: () =>
    new ImportError(
      'Dit XML-bestand is geen MusicXML-partituur.',
      'This XML file is not a MusicXML score.',
    ),
  noXmlParser: () =>
    new ImportError(
      'XML kan in deze omgeving niet worden gelezen.',
      'XML cannot be parsed in this environment.',
    ),
  badMxl: (cause?: unknown) =>
    new ImportError(
      'Het .mxl-bestand kon niet worden uitgepakt of bevat geen partituur.',
      'The .mxl file could not be unpacked or does not contain a score.',
      { cause },
    ),
  museScore: () =>
    new ImportError(
      'Dit is een MuseScore-bestand. Open het in MuseScore, exporteer het als MusicXML (.mxl) of MIDI en importeer dat bestand.',
      'This is a MuseScore file. Open it in MuseScore, export it as MusicXML (.mxl) or MIDI, and import that file.',
    ),
  allTracksIgnored: () =>
    new ImportError(
      'Alle sporen staan op "negeren". Kies minstens één spoor voor de linker- of rechterhand.',
      'All tracks are set to "ignore". Choose at least one track for the left or right hand.',
    ),
  noAbcTune: () =>
    new ImportError(
      'Geen ABC-melodie gevonden (verwacht minstens een K:-regel met noten erna).',
      'No ABC tune found (expected at least a K: line followed by notes).',
    ),
  generic: (cause?: unknown) =>
    new ImportError(
      'Het bestand kon niet worden geïmporteerd.',
      'The file could not be imported.',
      { cause },
    ),
};
