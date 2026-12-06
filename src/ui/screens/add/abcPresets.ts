import type { AddKey } from './strings';

export interface AbcPreset {
  id: string;
  label: AddKey;
  text: string;
}

export const ABC_PRESETS: AbcPreset[] = [
  {
    id: 'twinkle',
    label: 'exTwinkle',
    text: `X:1
T:Twinkle Twinkle Little Star
C:Traditioneel
M:4/4
L:1/4
Q:1/4=100
K:C
C C G G | A A G2 | F F E E | D D C2 |
G G F F | E E D2 | G G F F | E E D2 |
C C G G | A A G2 | F F E E | D D C2 |]
`,
  },
  {
    id: 'jacob',
    label: 'exJacob',
    text: `X:1
T:Vader Jacob
C:Traditioneel
M:4/4
L:1/4
Q:1/4=110
K:C
C D E C | C D E C | E F G2 | E F G2 |
G/A/ G/F/ E C | G/A/ G/F/ E C | C G, C2 | C G, C2 |]
`,
  },
  {
    id: 'ode',
    label: 'exOde',
    text: `X:1
T:Ode an die Freude
C:Ludwig van Beethoven
M:4/4
L:1/4
Q:1/4=108
K:C
E E F G | G F E D | C C D E | E3/2 D/ D2 |
E E F G | G F E D | C C D E | D3/2 C/ C2 |]
`,
  },
  {
    id: 'twohands',
    label: 'exTwoHands',
    text: `X:1
T:Twinkle met twee handen
M:4/4
L:1/4
Q:1/4=90
K:C
V:1 clef=treble
C C G G | A A G2 | F F E E | D D C2 |]
V:2 clef=bass
C,2 E,2 | F,2 E,2 | D,2 C,2 | G,,2 C,2 |]
`,
  },
  {
    id: 'blank',
    label: 'exBlank',
    text: `X:1
T:
M:4/4
L:1/4
Q:1/4=100
K:C
`,
  },
];

/** Cheat sheet rows: code shown in mono, explanation key. */
export const ABC_CHEATS: { code: string; key: AddKey }[] = [
  { code: 'T:Titel', key: 'cheatT' },
  { code: 'M:4/4', key: 'cheatM' },
  { code: 'L:1/4', key: 'cheatL' },
  { code: 'Q:1/4=100', key: 'cheatQ' },
  { code: 'K:G', key: 'cheatK' },
  { code: 'C D E F G A B', key: 'cheatLow' },
  { code: 'c d e', key: 'cheatHigh' },
  { code: "c'  C,", key: 'cheatOct' },
  { code: '^F  _B  =B', key: 'cheatAcc' },
  { code: 'C2  C/2', key: 'cheatLen' },
  { code: 'z', key: 'cheatRest' },
  { code: '|', key: 'cheatBar' },
  { code: '[CEG]', key: 'cheatChord' },
  { code: 'V:2 clef=bass', key: 'cheatVoices' },
];

/** Quick-insert buttons above the editor (hard-to-reach symbols on a tablet keyboard). */
export const ABC_INSERTS: string[] = ['|', "'", ',', '^', '_', 'z', '2', '/2', '[', ']', '|]'];
