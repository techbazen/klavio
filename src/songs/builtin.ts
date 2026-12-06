/**
 * Klavio's built-in song library: beginner-friendly two-hand piano arrangements of public-domain
 * music, written in ABC notation (parsed by src/import/abc.ts, see library.ts).
 *
 * Conventions used by every tune:
 *  - Voice 1 is the right hand (treble clef, name "Rechterhand"); voice 2 (and 3 where the left
 *    hand has two independent layers) is the left hand (bass clef, name "Linkerhand"). The bass
 *    clef is what makes the importer assign a voice to the left hand.
 *  - Pitches are absolute ABC pitches (C = middle C = C4, c = C5, C, = C3); clef does not
 *    transpose.
 *  - Fingering is given with !1!..!5! decorations on the first note of every phrase and wherever
 *    the hand position changes.
 *  - Every bar of every voice is complete; only the first bar may be a pickup (anacrusis), in
 *    which case all voices share the same pickup length.
 *  - The two hands never play the same key at the same time: the importer would merge such
 *    notes (src/import/util.ts normalizeNotes).
 *  - No blank lines inside a tune (a blank line ends an ABC tune).
 *
 * Bump `version` of a song whenever its ABC changes, so stored copies can be refreshed.
 */

export interface BuiltinSong {
  /** Stable slug; the Song id is `builtin-<id>`. */
  id: string;
  /** Content version of this entry (bump on every change of the arrangement). */
  version: number;
  /**
   * Curated difficulty 1 (very easy) .. 10 (very hard), on the same scale as the estimate the
   * importer computes for user songs. The library is hand-ordered, so its levels are set by hand
   * instead of relying on the heuristic estimate (which overrates e.g. quick eighth notes in a
   * children's song).
   */
  difficulty: number;
  title: string;
  artist: string;
  tags: string[];
  /** Composer, year, licence; shown on the song page. */
  notesText: string;
  /** The arrangement in ABC 2.1 notation. */
  abc: string;
}

/**
 * Template tag that removes the common leading indentation and the surrounding blank lines, so
 * the tunes can be indented in this file while every ABC line still starts at column 0.
 */
function abc(strings: TemplateStringsArray, ...values: unknown[]): string {
  const raw = String.raw({ raw: strings }, ...values);
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && !lines[0].trim()) lines.shift();
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const indent = indents.length ? Math.min(...indents) : 0;
  return `${lines.map((l) => l.slice(indent).trimEnd()).join('\n')}\n`;
}

const PD = 'Publiek domein.';

export const BUILTIN_SONGS: BuiltinSong[] = [
  // ------------------------------------------------------------------ 1
  {
    id: 'twinkle-twinkle',
    version: 1,
    difficulty: 1,
    title: 'Twinkle Twinkle Little Star (Altijd is Kortjakje ziek)',
    artist: 'Traditioneel',
    tags: ['beginner', 'kinderliedje'],
    notesText: `Traditioneel; Franse melodie "Ah ! vous dirai-je, maman" (18e eeuw). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:1
      T:Twinkle Twinkle Little Star
      C:Traditioneel
      M:4/4
      L:1/4
      Q:1/4=96
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      % Rechterhand: duim op C, daarna de hand op D-A (D=1 ... A=5).
      V:1
      !1!C C !4!G G | !5!A A G2 | !3!F F E E | !1!D D C2 |
      V:2
      !5!C,4 | !2!F,2 !5!C,2 | !2!F,2 !5!C,2 | !1!G,2 !5!C,2 |
      V:1
      !4!G G F F | E E D2 | G G F F | E E D2 |
      V:2
      !5!C,2 !1!G,2 | C,2 G,2 | C,2 G,2 | C,2 G,2 |
      V:1
      !1!C C !4!G G | !5!A A G2 | !3!F F E E | !1!D D C2 |]
      V:2
      !5!C,4 | !2!F,2 !5!C,2 | !2!F,2 !5!C,2 | !1!G,2 !5!C,2 |]
    `,
  },
  // ------------------------------------------------------------------ 2
  {
    id: 'vader-jacob',
    version: 1,
    difficulty: 1,
    title: 'Vader Jacob (Frère Jacques)',
    artist: 'Traditioneel',
    tags: ['beginner', 'kinderliedje'],
    notesText: `Traditioneel (Frankrijk, 18e eeuw). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:2
      T:Vader Jacob
      C:Traditioneel
      M:4/4
      L:1/4
      Q:1/4=100
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      V:1
      !1!C !2!D !3!E !1!C | C D E C | !3!E !4!F !5!G2 | E F G2 |
      V:2
      !5!C,2 !1!G,2 | C,2 G,2 | C,2 G,2 | C,2 G,2 |
      % "Alle klokken luiden": hand op D-A; "bim bam bom": duim op de lage G.
      V:1
      !4!G/A/ G/F/ E !1!C | !4!G/A/ G/F/ E !1!C | !4!C !1!G, !4!C2 | C G, C2 |]
      V:2
      C,2 G,2 | C,2 G,2 | !5!C,4 | C,4 |]
    `,
  },
  // ------------------------------------------------------------------ 3
  {
    id: 'ode-an-die-freude',
    version: 1,
    difficulty: 2,
    title: 'Ode an die Freude',
    artist: 'Ludwig van Beethoven',
    tags: ['beginner', 'klassiek'],
    notesText: `Ludwig van Beethoven, 1824: thema uit de finale van de Negende Symfonie (vereenvoudigd). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:3
      T:Ode an die Freude
      C:Ludwig van Beethoven
      M:4/4
      L:1/4
      Q:1/4=100
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      V:1
      !3!E E F G | G F E D | C C D E | E3/2 D/ D2 |
      V:2
      !2!C,4 | !5!G,,4 | C,4 | G,,4 |
      V:1
      !3!E E F G | G F E D | C C D E | D3/2 C/ C2 |
      V:2
      C,4 | G,,4 | C,4 | G,,2 C,2 |
      V:1
      !2!D D E C | D E/F/ E C | D E/F/ E D | !2!C !3!D !1!G,2 |
      V:2
      !5!G,,2 !2!C,2 | G,,2 C,2 | G,,2 !3!B,,2 | !2!C,2 !5!G,,2 |
      V:1
      !3!E E F G | G F E D | C C D E | D3/2 C/ C2 |]
      V:2
      C,4 | G,,4 | C,4 | G,,2 C,2 |]
    `,
  },
  // ------------------------------------------------------------------ 4
  {
    id: 'sinterklaas-kapoentje',
    version: 1,
    difficulty: 2,
    title: 'Sinterklaas kapoentje',
    artist: 'Traditioneel',
    tags: ['beginner', 'kinderliedje', 'feest'],
    notesText: `Traditioneel Nederlands sinterklaasliedje (19e eeuw). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:4
      T:Sinterklaas kapoentje
      C:Traditioneel
      M:2/4
      L:1/8
      Q:1/4=96
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      % Rechterhand op D-A (D=1 ... A=5), de duim reikt aan het eind naar C.
      V:1
      |: !4!G G !5!A A | !4!G2 !2!E2 | G G A A | G2 E2 |
      V:2
      |: !5!C,2 !1!G,2 | C,2 G,2 | C,2 G,2 | C,2 G,2 |
      V:1
      !3!F F !4!G G | !3!F2 !1!D2 | !2!E E !3!F F | !2!E2 !1!C2 :|
      V:2
      !5!G,,2 !1!D,2 | G,,2 D,2 | !5!C,2 !1!G,2 | C,4 :|
    `,
  },
  // ------------------------------------------------------------------ 5
  {
    id: 'happy-birthday',
    version: 1,
    difficulty: 2,
    title: 'Happy Birthday',
    artist: 'Mildred J. Hill',
    tags: ['beginner', 'feest'],
    notesText: `Melodie: Mildred J. Hill, 1893 ("Good Morning to All"). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:5
      T:Happy Birthday
      C:Mildred J. Hill
      M:3/4
      L:1/8
      Q:1/4=100
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      V:1
      !1!G>G | !2!A2 !1!G2 !4!c2 | !3!B4 !1!G>G | !2!A2 !1!G2 !5!d2 | !4!c4 !1!G>G |
      V:2
      z2 | !1!C,6 | !4!G,,6 | G,,6 | !1!C,6 |
      V:1
      !5!g2 !3!e2 !1!c2 | !2!B2 !1!A2 !5!f>f | !4!e2 !2!c2 !3!d2 | !2!c4 z2 |]
      V:2
      C,6 | !5!F,,6 | !1!C,4 !4!G,,2 | !1!C,4 z2 |]
    `,
  },
  // ------------------------------------------------------------------ 6
  {
    id: 'jingle-bells',
    version: 1,
    difficulty: 2,
    title: 'Jingle Bells',
    artist: 'James Lord Pierpont',
    tags: ['beginner', 'feest', 'kerst'],
    notesText: `James Lord Pierpont, 1857: refrein. Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:6
      T:Jingle Bells
      C:James Lord Pierpont
      M:4/4
      L:1/4
      Q:1/4=112
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      % Rechterhand blijft de hele tijd op C-G (C=1 ... G=5).
      V:1
      !3!E E E2 | E E E2 | E !5!G !1!C3/2 !2!D/ | !3!E4 |
      V:2
      !5!C,2 !1!G,2 | C,2 G,2 | C,2 G,2 | C,2 G,2 |
      V:1
      !4!F F F3/2 F/ | F !3!E E E/E/ | E !2!D D E | D2 !5!G2 |
      V:2
      !2!F,2 !5!C,2 | C,2 G,2 | !5!D,2 !1!A,2 | !1!G,2 !4!D,2 |
      V:1
      !3!E E E2 | E E E2 | E !5!G !1!C3/2 !2!D/ | !3!E4 |
      V:2
      !5!C,2 !1!G,2 | C,2 G,2 | C,2 G,2 | C,2 G,2 |
      V:1
      !4!F F F3/2 F/ | F !3!E E E/E/ | !5!G G !4!F !2!D | !1!C4 |]
      V:2
      !2!F,2 !5!C,2 | C,2 G,2 | !1!G,2 !4!D,2 | !5!C,4 |]
    `,
  },
  // ------------------------------------------------------------------ 7
  {
    id: 'amazing-grace',
    version: 1,
    difficulty: 3,
    title: 'Amazing Grace',
    artist: 'Traditioneel',
    tags: ['beginner', 'traditioneel'],
    notesText: `Traditioneel: melodie "New Britain" (VS, 1829), tekst John Newton (1779). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:7
      T:Amazing Grace
      C:Traditioneel
      M:3/4
      L:1/4
      Q:1/4=84
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:G
      % De melodie gebruikt geen F#: alleen witte toetsen.
      V:1
      !1!D | !2!G2 !4!B/!2!G/ | !4!B2 !3!A | !2!G2 !1!E | !1!D2 D | !2!G2 !4!B/!2!G/ | !4!B2 !3!A | !5!d3- | d2 !3!B |
      V:2
      z | !5!G,,2 !2!D, | G,,2 D, | !4!C,2 !1!G, | !5!G,,2 !2!D, | G,,2 D, | G,,2 D, | !4!D,2 !1!A, | D,2 A, |
      V:1
      !5!d2 !3!B/!1!G/ | !3!B2 !2!A | !1!G2 !1!E | !1!D2 D | !2!G2 !4!B/!2!G/ | !4!B2 !3!A | !2!G3- | G2 z |]
      V:2
      !5!G,,2 !2!D, | G,,2 D, | !4!C,2 !1!G, | !5!G,,2 !2!D, | G,,2 D, | !4!D,2 !1!A, | !5!G,,2 !2!D, | G,,2 z |]
    `,
  },
  // ------------------------------------------------------------------ 8
  {
    id: 'greensleeves',
    version: 1,
    difficulty: 4,
    title: 'Greensleeves',
    artist: 'Traditioneel',
    tags: ['gemiddeld', 'traditioneel'],
    notesText: `Traditioneel (Engeland, 16e eeuw). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:8
      T:Greensleeves
      C:Traditioneel
      M:3/4
      L:1/4
      Q:1/4=108
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:Am
      % Couplet
      V:1
      !1!A | !2!c2 !3!d | !4!e3/2 !5!f/ !4!e | !3!d2 !1!B | !1!G3/2 !2!A/ !3!B | !4!c2 !2!A | A3/2 !1!^G/ !2!A | !3!B2 !1!^G | !1!E2 !1!A |
      V:2
      z | !5!A,, !2!E, !1!A, | A,, E, A, | !5!G,, !2!D, !1!G, | G,, D, G, | A,, E, A, | A,, E, A, | !5!E,, !2!B,, !1!E, | E,, B,, E, |
      V:1
      !2!c2 !3!d | !4!e3/2 !5!f/ !4!e | !3!d2 !1!B | !1!G3/2 !2!A/ !3!B | !4!c3/2 !3!B/ !2!A | !1!^G3/2 !2!^F/ !1!^G | !2!A3- | A2 z |
      V:2
      A,, E, A, | A,, E, A, | G,, D, G, | G,, D, G, | A,, E, A, | E,, B,, E, | A,, E, A, | A,,2 z |
      % Refrein
      V:1
      !5!g3 | g3/2 !4!^f/ !3!e | !2!d2 !1!B | !1!G3/2 !2!A/ !3!B | !4!c2 !2!A | A3/2 !1!^G/ !2!A | !3!B2 !1!^G | !1!E3 |
      V:2
      !5!C, !2!G, !1!C | C, G, C | !5!G,, !2!D, !1!G, | G,, D, G, | !5!A,, !2!E, !1!A, | A,, E, A, | !5!E,, !2!B,, !1!E, | E,, B,, E, |
      V:1
      !5!g3 | g3/2 !4!^f/ !3!e | !2!d2 !1!B | !1!G3/2 !2!A/ !3!B | !4!c3/2 !3!B/ !2!A | !1!^G3/2 !2!^F/ !1!^G | !2!A3- | A3 |]
      V:2
      C, G, C | C, G, C | G,, D, G, | G,, D, G, | A,, E, A, | E,, B,, E, | A,, E, A, | A,,3 |]
    `,
  },
  // ------------------------------------------------------------------ 9
  {
    id: 'menuet-in-g',
    version: 1,
    difficulty: 4,
    title: 'Menuet in G',
    artist: 'Christian Petzold',
    tags: ['gemiddeld', 'klassiek'],
    notesText: `Christian Petzold, ca. 1725: uit het Notenbüchlein für Anna Magdalena Bach (BWV Anh. 114), maten 1-16. Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:9
      T:Menuet in G
      C:Christian Petzold
      M:3/4
      L:1/8
      Q:1/4=104
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:G
      V:1
      !5!d2 !1!G !2!A !3!B !4!c | !5!d2 !1!G2 G2 | !3!e2 !1!c d e f | !5!g2 !1!G2 G2 |
      V:2
      !5!G,4 !4!A,2 | !3!B,6 | !2!C6 | !3!B,6 |
      V:1
      !4!c2 d c B A | !3!B2 c B A G | !1!F2 !2!G A B G | !3!A6 |
      V:2
      !4!A,6 | !5!G,6 | !1!D2 !3!B,2 !5!G,2 | !1!D2 !5!D,2 !1!C2 |
      V:1
      !5!d2 !1!G !2!A !3!B !4!c | !5!d2 !1!G2 G2 | !3!e2 !1!c d e f | !5!g2 !1!G2 G2 |
      V:2
      !2!B,4 !3!A,2 | !4!G,4 !2!B,2 | !1!C6 | !2!B,2 !1!C B, A, G, |
      V:1
      !4!c2 d c B A | !3!B2 c B A G | !3!A2 B A G F | !2!G6 |]
      V:2
      !3!A,4 !5!F,2 | !4!G,4 !2!B,2 | !2!C2 !1!D2 !5!D,2 | !1!G,4 !5!G,,2 |]
    `,
  },
  // ------------------------------------------------------------------ 10
  {
    id: 'fur-elise',
    version: 1,
    difficulty: 5,
    title: 'Für Elise',
    artist: 'Ludwig van Beethoven',
    tags: ['gemiddeld', 'klassiek'],
    notesText: `Ludwig van Beethoven, 1810: Bagatelle in a-klein, WoO 59, eerste deel (thema met herhaling, tussenspel en terugkeer van het thema). ${PD}`,
    abc: abc`
      X:10
      T:Für Elise
      C:Ludwig van Beethoven
      M:3/8
      L:1/16
      Q:3/8=42
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:Am
      % Thema (2x)
      V:1
      !5!e !4!^d |: !5!e ^d e !1!B !4!=d !3!c | !1!A2 z !1!C !2!E !3!A | !4!B2 z !1!E !2!^G !4!B | !5!c2 z !1!E !5!e !4!^d |
      V:2
      z2 |: z6 | !5!A,,!2!E,!1!A, z3 | !5!E,,!2!E,!1!^G, z3 | !5!A,,!2!E,!1!A, z3 |
      V:1
      !5!e ^d e !1!B !4!=d !3!c | !1!A2 z !1!C !2!E !3!A | !4!B2 z !1!E !4!c !3!B |1 !2!A2 z2 !5!e !4!^d :|2 !2!A2 z !1!B !2!c !3!d ||
      V:2
      z6 | A,,E,A, z3 | E,,E,^G, z3 |1 A,,E,A, z3 :|2 A,,E,A, z3 ||
      % Tussenspel
      V:1
      !4!e3 !1!G !5!f !4!e | !3!d3 !1!F !4!e !3!d | !2!c3 !1!E !3!d !2!c | !1!B2 z !1!E !5!e z | z !1!e !5!e' z z !4!^d | !5!e z z !4!^d !5!e !4!^d |
      V:2
      !5!C,!2!G,!1!C z3 | !5!G,,!2!G,!1!B, z3 | !5!A,,!2!E,!1!A, z3 | !5!E,,!2!E,!1!^G, z3 | z6 | z6 |
      % Thema
      V:1
      !5!e ^d e !1!B !4!=d !3!c | !1!A2 z !1!C !2!E !3!A | !4!B2 z !1!E !2!^G !4!B | !5!c2 z !1!E !5!e !4!^d |
      V:2
      z6 | !5!A,,!2!E,!1!A, z3 | !5!E,,!2!E,!1!^G, z3 | A,,E,A, z3 |
      V:1
      !5!e ^d e !1!B !4!=d !3!c | !1!A2 z !1!C !2!E !3!A | !4!B2 z !1!E !4!c !3!B | !2!A6 |]
      V:2
      z6 | A,,E,A, z3 | E,,E,^G, z3 | !5!A,,!2!E,!1!A,4 |]
    `,
  },
  // ------------------------------------------------------------------ 11
  {
    id: 'canon-in-d',
    version: 1,
    difficulty: 4,
    title: 'Canon in D',
    artist: 'Johann Pachelbel',
    tags: ['gemiddeld', 'klassiek'],
    notesText: `Johann Pachelbel, ca. 1680: vereenvoudigd, met de grondbas in de linkerhand en de eerste variaties van de canon in de rechterhand. Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:11
      T:Canon in D
      C:Johann Pachelbel
      M:4/4
      L:1/4
      Q:1/4=96
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:D
      % De grondbas (D A B F# G D G A) herhaalt zich elke vier maten.
      V:1
      !4!f2 !3!e2 | !2!d2 !1!c2 | !2!B2 !1!A2 | !2!B2 !3!c2 |
      V:2
      !1!D,2 !4!A,,2 | !3!B,,2 !5!F,,2 | !1!G,,2 !5!D,,2 | !2!G,,2 !1!A,,2 |
      V:1
      !4!d2 !3!c2 | !2!B2 !1!A2 | !3!G2 !2!F2 | !3!G2 !1!E2 |
      V:2
      !1!D,2 !4!A,,2 | !3!B,,2 !5!F,,2 | !1!G,,2 !5!D,,2 | !2!G,,2 !1!A,,2 |
      V:1
      !1!D !3!F !5!A !4!G | !3!F !1!D !3!F !2!E | !2!D !1!B, !2!D !5!A | !3!G !5!B !4!A !3!G |
      V:2
      !1!D,2 !4!A,,2 | !3!B,,2 !5!F,,2 | !1!G,,2 !5!D,,2 | !2!G,,2 !1!A,,2 |
      V:1
      !3!F !1!D !2!E !5!c | !1!d !3!f !5!a !1!A | !4!B !2!G !3!A !1!F | !1!D !5!d d3/2 !4!c/ |
      V:2
      !1!D,2 !4!A,,2 | !3!B,,2 !5!F,,2 | !1!G,,2 !5!D,,2 | !2!G,,2 !1!A,,2 |
      V:1
      !4!f2 !3!e2 | !2!d2 !1!c2 | !2!B2 !1!A2 | !2!B2 !3!c2 | !1![FAd]4 |]
      V:2
      !1!D,2 !4!A,,2 | !3!B,,2 !5!F,,2 | !1!G,,2 !5!D,,2 | !2!G,,2 !1!A,,2 | !5![D,,D,]4 |]
    `,
  },
  // ------------------------------------------------------------------ 12
  {
    id: 'prelude-in-c',
    version: 1,
    difficulty: 5,
    title: 'Prelude in C',
    artist: 'Johann Sebastian Bach',
    tags: ['gemiddeld', 'klassiek'],
    notesText: `Johann Sebastian Bach, 1722: Das Wohltemperierte Klavier I, Prelude nr. 1 (BWV 846), maten 1-11, zoals geschreven. ${PD}`,
    abc: abc`
      X:12
      T:Prelude in C
      C:Johann Sebastian Bach
      M:4/4
      L:1/16
      Q:1/4=66
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      V:3 clef=bass name="Linkerhand"
      K:C
      % Elke halve maat: linkerhand twee aangehouden tonen, rechterhand drie tonen tweemaal.
      V:1
      z2 !1!G !3!c !5!e G c e z2 G c e G c e | z2 !1!A d f A d f z2 A d f A d f | z2 !1!G d f G d f z2 G d f G d f | z2 !1!G c e G c e z2 G c e G c e |
      V:2
      !5!C8 C8 | C8 C8 | B,8 B,8 | C8 C8 |
      V:3
      z !2!E7 z E7 | z D7 z D7 | z D7 z D7 | z E7 z E7 |
      V:1
      z2 !1!A e a A e a z2 A e a A e a | z2 !1!^F A d F A d z2 F A d F A d | z2 !1!G d g G d g z2 G d g G d g | z2 !1!E G c E G c z2 E G c E G c |
      V:2
      C8 C8 | C8 C8 | B,8 B,8 | B,8 B,8 |
      V:3
      z E7 z E7 | z D7 z D7 | z D7 z D7 | z C7 z C7 |
      V:1
      z2 !1!E G c E G c z2 E G c E G c | z2 !1!D ^F c D F c z2 D F c D F c | z2 !1!D G B D G B z2 D G B D G B |]
      V:2
      A,8 A,8 | !5!D,8 D,8 | G,8 G,8 |]
      V:3
      z C7 z C7 | z !1!A,7 z A,7 | z B,7 z B,7 |]
    `,
  },
  // ------------------------------------------------------------------ 13
  {
    id: 'gymnopedie-1',
    version: 1,
    difficulty: 5,
    title: 'Gymnopédie nr. 1',
    artist: 'Erik Satie',
    tags: ['gemiddeld', 'klassiek'],
    notesText: `Erik Satie, 1888: opening (maten 1-12), "Lent et douloureux". ${PD}`,
    abc: abc`
      X:13
      T:Gymnopédie No. 1
      C:Erik Satie
      M:3/4
      L:1/4
      Q:1/4=72
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:D
      % Linkerhand: bas op tel 1, akkoord op tel 2 (Gmaj7 en Dmaj7 om en om).
      V:1
      z3 | z3 | z3 | z3 |
      V:2
      !5!G,, !5![B,DF]2 | !5!D, !5![A,CF]2 | !5!G,, !5![B,DF]2 | !5!D, !5![A,CF]2 |
      V:1
      z !3!f !5!a | !4!g !3!f !2!c | !1!B !2!c !3!d | !1!A3 |
      V:2
      G,, [B,DF]2 | D, [A,CF]2 | G,, [B,DF]2 | D, [A,CF]2 |
      % De lange F# van de melodie klinkt boven de akkoorden; die laten hun F# hier weg.
      V:1
      !1!F3- | F3- | F3- | F3 |]
      V:2
      G,, !5![B,D]2 | D, !5![A,C]2 | G,, [B,D]2 | D, [A,C]2 |]
    `,
  },
  // ------------------------------------------------------------------ 14
  {
    id: 'rondo-alla-turca',
    version: 1,
    difficulty: 7,
    title: 'Rondo alla turca',
    artist: 'Wolfgang Amadeus Mozart',
    tags: ['gevorderd', 'klassiek'],
    notesText: `Wolfgang Amadeus Mozart, ca. 1783: Rondo "Alla turca" uit de Pianosonate in A, KV 331, beginthema (ingekort). Bewerking: Klavio. ${PD}`,
    abc: abc`
      X:14
      T:Rondo alla turca
      C:Wolfgang Amadeus Mozart
      M:2/4
      L:1/16
      Q:1/4=108
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:Am
      V:1
      !3!B !2!A !1!^G !2!A | !4!c2 z2 !3!d !2!c !1!B !2!c | !4!e2 z2 !3!f !2!e !1!^d !2!e | !4!b !3!a !2!^g !3!a b a ^g a | !5!c'4 !3!a2 !5!c'2 |
      V:2
      z4 | !5!A,2 !2![CE]2 [CE]2 [CE]2 | A,2 [CE]2 [CE]2 [CE]2 | A,2 [CE]2 [CE]2 [CE]2 | A,2 [CE]2 [CE]2 [CE]2 |
      V:1
      !4!b2 !3!a2 !2!^g2 !3!a2 | !4!b2 a2 ^g2 a2 | !5!b2 !4!a2 !3!^g2 !2!^f2 | !1!e4 !3!B !2!A !1!^G !2!A |
      V:2
      !5!E,2 !2![^G,B,]2 [^G,B,]2 [^G,B,]2 | E,2 [^G,B,]2 [^G,B,]2 [^G,B,]2 | E,2 [^G,B,]2 [^G,B,]2 [^G,B,]2 | E,2 [^G,B,]2 !5!E,,4 |
      V:1
      !4!c2 z2 !3!d !2!c !1!B !2!c | !4!e2 z2 !3!f !2!e !1!^d !2!e | !4!b !3!a !2!^g !3!a b a ^g a | !5!c'4 !3!a2 !4!b2 |
      V:2
      !5!A,2 !2![CE]2 [CE]2 [CE]2 | A,2 [CE]2 [CE]2 [CE]2 | A,2 [CE]2 [CE]2 [CE]2 | A,2 [CE]2 [CE]2 [CE]2 |
      V:1
      !5!c'2 !4!b2 !3!a2 !2!^g2 | !4!a2 !2!e2 !3!f2 !1!d2 | !3!c4 !2!B3 !1!A | !1!A4 z4 |]
      V:2
      A,2 [CE]2 !5!E,2 [^G,B,]2 | A,2 [CE]2 !5!D,2 [F,A,]2 | !5!E,2 [A,C]2 E,2 [^G,D]2 | !5![A,,A,]4 z4 |]
    `,
  },
  // ------------------------------------------------------------------ 15
  {
    id: 'c-majeur-toonladder',
    version: 1,
    difficulty: 1,
    title: 'C-majeur toonladder',
    artist: 'Oefening',
    tags: ['beginner', 'oefening'],
    notesText:
      'Opwarmoefening: de toonladder van C, eerst rechts, dan links, dan samen. Rechts 1-2-3, duim onderdoor, 1-2-3-4-5; links 5-4-3-2-1, derde vinger erover, 3-2-1.',
    abc: abc`
      X:15
      T:C-majeur toonladder
      C:Oefening
      M:4/4
      L:1/4
      Q:1/4=80
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      % Rechterhand alleen
      V:1
      !1!C !2!D !3!E !1!F | !2!G !3!A !4!B !5!c | !4!B !3!A !2!G !1!F | !3!E !2!D !1!C2 |
      V:2
      z4 | z4 | z4 | z4 |
      % Linkerhand alleen
      V:1
      z4 | z4 | z4 | z4 |
      V:2
      !5!C, !4!D, !3!E, !2!F, | !1!G, !3!A, !2!B, !1!C | !2!B, !3!A, !1!G, !2!F, | !3!E, !4!D, !5!C,2 |
      % Samen
      V:1
      !1!C !2!D !3!E !1!F | !2!G !3!A !4!B !5!c | !4!B !3!A !2!G !1!F | !3!E !2!D !1!C2 |]
      V:2
      !5!C, !4!D, !3!E, !2!F, | !1!G, !3!A, !2!B, !1!C | !2!B, !3!A, !1!G, !2!F, | !3!E, !4!D, !5!C,2 |]
    `,
  },
  // ------------------------------------------------------------------ 16
  {
    id: 'vijfvingeroefening',
    version: 1,
    difficulty: 1,
    title: 'Vijfvingeroefening',
    artist: 'Oefening',
    tags: ['beginner', 'oefening'],
    notesText:
      'Opwarmoefening: elke vinger op zijn eigen toets (C-D-E-F-G). Eerst rechts, dan links, dan samen in dezelfde richting en tot slot in spiegelbeeld (beide handen dezelfde vingers).',
    abc: abc`
      X:16
      T:Vijfvingeroefening
      C:Oefening
      M:4/4
      L:1/4
      Q:1/4=80
      V:1 clef=treble name="Rechterhand"
      V:2 clef=bass name="Linkerhand"
      K:C
      % Rechterhand alleen
      V:1
      !1!C !2!D !3!E !4!F | !5!G4 | !5!G !4!F !3!E !2!D | !1!C4 |
      V:2
      z4 | z4 | z4 | z4 |
      % Linkerhand alleen
      V:1
      z4 | z4 | z4 | z4 |
      V:2
      !5!C, !4!D, !3!E, !2!F, | !1!G,4 | !1!G, !2!F, !3!E, !4!D, | !5!C,4 |
      % Samen, dezelfde richting
      V:1
      !1!C !2!D !3!E !4!F | !5!G4 | !5!G !4!F !3!E !2!D | !1!C4 |
      V:2
      !5!C, !4!D, !3!E, !2!F, | !1!G,4 | !1!G, !2!F, !3!E, !4!D, | !5!C,4 |
      % Samen, spiegelbeeld: beide handen gebruiken tegelijk dezelfde vinger
      V:1
      !1!C !2!D !3!E !4!F | !5!G4 | !5!G !4!F !3!E !2!D | !1!C4 |]
      V:2
      !1!G, !2!F, !3!E, !4!D, | !5!C,4 | !5!C, !4!D, !3!E, !2!F, | !1!G,4 |]
    `,
  },
];
