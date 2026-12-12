/**
 * Lightweight English lemmatizer + O(N) single-pass text tokenizer & matcher.
 * Shared across offline dictionary lookup and CSS.highlights webpage vocabulary highlighter.
 */

export const IRREGULAR_LEMMAS: Record<string, string> = {
  am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  has: 'have', had: 'have', having: 'have',
  does: 'do', did: 'do', done: 'do', doing: 'do',
  went: 'go', gone: 'go', goes: 'go',
  saw: 'see', seen: 'see',
  came: 'come',
  took: 'take', taken: 'take',
  made: 'make',
  got: 'get', gotten: 'get',
  gave: 'give', given: 'give',
  found: 'find',
  thought: 'think',
  told: 'tell',
  became: 'become',
  showed: 'show', shown: 'show',
  left: 'leave',
  felt: 'feel',
  brought: 'bring',
  began: 'begin', begun: 'begin',
  kept: 'keep',
  held: 'hold',
  wrote: 'write', written: 'write',
  stood: 'stand',
  heard: 'hear',
  meant: 'mean',
  met: 'meet',
  ran: 'run',
  paid: 'pay',
  sat: 'sit',
  spoke: 'speak', spoken: 'speak',
  lay: 'lie', lain: 'lie', lying: 'lie',
  led: 'lead',
  grew: 'grow', grown: 'grow',
  lost: 'lose',
  fell: 'fall', fallen: 'fall',
  sent: 'send',
  built: 'build',
  understood: 'understand',
  drew: 'draw', drawn: 'draw',
  broke: 'break', broken: 'break',
  spent: 'spend',
  rose: 'rise', risen: 'rise',
  drove: 'drive', driven: 'drive',
  bought: 'buy',
  wore: 'wear', worn: 'wear',
  chose: 'choose', chosen: 'choose',
  flew: 'fly', flown: 'fly',
  forgot: 'forget', forgotten: 'forget',
  caught: 'catch',
  taught: 'teach',
  fought: 'fight',
  sought: 'seek',
  sold: 'sell',
  shook: 'shake', shaken: 'shake',
  sang: 'sing', sung: 'sing',
  sank: 'sink', sunk: 'sink',
  swam: 'swim', swum: 'swim',
  threw: 'throw', thrown: 'throw',
  knew: 'know', known: 'know',
  blew: 'blow', blown: 'blow',
  woke: 'wake', woken: 'wake',
  froze: 'freeze', frozen: 'freeze',
  stole: 'steal', stolen: 'steal',
  hid: 'hide', hidden: 'hide',
  bit: 'bite', bitten: 'bite',
  rode: 'ride', ridden: 'ride',
  forgave: 'forgive', forgiven: 'forgive',
  forbade: 'forbid', forbidden: 'forbid',
  withdrew: 'withdraw', withdrawn: 'withdraw',
  underwent: 'undergo', undergone: 'undergo',
  overcame: 'overcome',
  arose: 'arise', arisen: 'arise',
  bore: 'bear', borne: 'bear', born: 'bear',
  tore: 'tear', torn: 'tear',
  swore: 'swear', sworn: 'swear',
  struck: 'strike', stricken: 'strike',
  stuck: 'stick',
  dug: 'dig',
  hung: 'hang',
  lit: 'light',
  slid: 'slide',
  slept: 'sleep',
  swept: 'sweep',
  wept: 'weep',
  crept: 'creep',
  dealt: 'deal',
  leapt: 'leap',
  burnt: 'burn',
  learnt: 'learn',
  dreamt: 'dream',
  fed: 'feed',
  fled: 'flee',
  bled: 'bleed',
  bred: 'breed',
  sped: 'speed',
  bound: 'bind',
  wound: 'wind',
  ground: 'grind',
  // Irregular plurals & comparatives
  children: 'child',
  men: 'man',
  women: 'woman',
  people: 'person',
  teeth: 'tooth',
  feet: 'foot',
  geese: 'goose',
  mice: 'mouse',
  oxen: 'ox',
  criteria: 'criterion',
  phenomena: 'phenomenon',
  analyses: 'analysis',
  crises: 'crisis',
  hypotheses: 'hypothesis',
  theses: 'thesis',
  bases: 'basis',
  diagnoses: 'diagnosis',
  indices: 'index',
  appendices: 'appendix',
  matrices: 'matrix',
  foci: 'focus',
  radii: 'radius',
  nuclei: 'nucleus',
  stimuli: 'stimulus',
  fungi: 'fungus',
  data: 'datum',
  media: 'medium',
  curricula: 'curriculum',
  strata: 'stratum',
  alumni: 'alumnus',
  better: 'good',
  best: 'good',
  worse: 'bad',
  worst: 'bad',
  further: 'far',
  furthest: 'far',
  farther: 'far',
  farthest: 'far',
  elder: 'old',
  eldest: 'old',
  leaves: 'leaf',
  lives: 'life',
  knives: 'knife',
  wives: 'wife',
  wolves: 'wolf',
  halves: 'half',
  shelves: 'shelf',
  thieves: 'thief',
  calves: 'calf',
  loaves: 'loaf',
};

const DOUBLE_CONSONANTS = new Set(['b', 'd', 'g', 'l', 'm', 'n', 'p', 'r', 't', 'z']);

export function normalizeLookupWord(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^a-z]+|[^a-z]+$/gi, '');
}

export function stripWordSymbols(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Generates candidate canonical base forms (lemmas) for an English word in priority order.
 */
export function getLemmaCandidates(rawWord: string): string[] {
  const w = normalizeLookupWord(rawWord);
  if (!w || w.length < 2) return w ? [w] : [];

  const out: string[] = [];
  const push = (cand: string) => {
    if (cand.length >= 2 && !out.includes(cand)) out.push(cand);
  };

  push(w);

  const irr = IRREGULAR_LEMMAS[w];
  if (irr) push(irr);

  // Possessive or contraction suffix
  if (w.endsWith("'s") || w.endsWith("’s")) {
    push(w.slice(0, -2));
  }

  // -ies -> -y (studies -> study, berries -> berry)
  if (w.length > 4 && w.endsWith('ies')) {
    push(`${w.slice(0, -3)}y`);
  }
  // -ves -> -f / -fe
  if (w.length > 4 && w.endsWith('ves')) {
    push(`${w.slice(0, -3)}f`);
    push(`${w.slice(0, -3)}fe`);
  }
  // -es -> '' or -e
  if (w.length > 3 && w.endsWith('es')) {
    push(w.slice(0, -2));
    push(w.slice(0, -1));
  }
  // -s -> ''
  if (w.length > 2 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    push(w.slice(0, -1));
  }

  // -ied -> -y (studied -> study)
  if (w.length > 4 && w.endsWith('ied')) {
    push(`${w.slice(0, -3)}y`);
  }
  // -ed -> '', -e, undouble consonant (stopped -> stop, abandoned -> abandon, created -> create)
  if (w.length > 4 && w.endsWith('ed')) {
    const stem = w.slice(0, -2);
    push(stem);
    push(`${stem}e`);
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLE_CONSONANTS.has(stem[stem.length - 1])
    ) {
      push(stem.slice(0, -1));
    }
  }

  // -ing -> '', -e, undouble consonant, -ying -> -ie (dying -> die, running -> run, creating -> create)
  if (w.length > 5 && w.endsWith('ing')) {
    const stem = w.slice(0, -3);
    push(stem);
    push(`${stem}e`);
    if (stem.endsWith('y') && stem.length >= 2) {
      push(`${stem.slice(0, -1)}ie`);
    }
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLE_CONSONANTS.has(stem[stem.length - 1])
    ) {
      push(stem.slice(0, -1));
    }
  }

  // -ier / -iest -> -y
  if (w.length > 4 && w.endsWith('ier')) {
    push(`${w.slice(0, -3)}y`);
  }
  if (w.length > 5 && w.endsWith('iest')) {
    push(`${w.slice(0, -4)}y`);
  }

  // -er / -est -> '', -e, undouble consonant
  if (w.length > 4 && w.endsWith('er')) {
    const stem = w.slice(0, -2);
    push(stem);
    push(`${stem}e`);
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLE_CONSONANTS.has(stem[stem.length - 1])
    ) {
      push(stem.slice(0, -1));
    }
  }
  if (w.length > 5 && w.endsWith('est')) {
    const stem = w.slice(0, -3);
    push(stem);
    push(`${stem}e`);
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLE_CONSONANTS.has(stem[stem.length - 1])
    ) {
      push(stem.slice(0, -1));
    }
  }

  return out;
}

export interface TokenVocabMatch {
  start: number;
  end: number;
  surface: string;
  canonical: string;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * Single-pass O(N) English tokenizer that matches words and their inflections
 * against a Set of canonical vocabulary words with zero RegExp backtracking.
 */
export function matchTextTokensAgainstVocab(
  text: string,
  vocabSet: ReadonlySet<string>,
  lemmaCache?: Map<string, string | null>,
): TokenVocabMatch[] {
  if (!text || vocabSet.size === 0) return [];
  const matches: TokenVocabMatch[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const c = text.charCodeAt(i);
    if (!isAsciiLetter(c)) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len) {
      const nc = text.charCodeAt(i);
      if (isAsciiLetter(nc) || (nc === 45 && i + 1 < len && isAsciiLetter(text.charCodeAt(i + 1)))) {
        i++;
      } else {
        break;
      }
    }
    const end = i;
    const wordLen = end - start;
    if (wordLen < 2 || wordLen > 40) continue;

    const surface = text.slice(start, end);
    const lower = surface.toLowerCase();

    let canonical: string | null | undefined = lemmaCache?.get(lower);
    if (canonical === undefined) {
      canonical = null;
      if (vocabSet.has(lower)) {
        canonical = lower;
      } else {
        const candidates = getLemmaCandidates(lower);
        for (let k = 1; k < candidates.length; k++) {
          if (vocabSet.has(candidates[k])) {
            canonical = candidates[k];
            break;
          }
        }
      }
      lemmaCache?.set(lower, canonical);
    }

    if (canonical) {
      matches.push({ start, end, surface, canonical });
    }
  }

  return matches;
}
