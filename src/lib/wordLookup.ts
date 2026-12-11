export const ETYMOLOGY_EXPANDED_STORAGE_KEY = 'lumina_etymology_expanded_v1';
const ETYMOLOGY_PREF_EVENT = 'lumina:etymology-expanded-changed';

export function extractLookupEnglishWord(raw: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^[\s"'“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'“”‘’()[\]{}<>,.;:!?—–·]+$/g, '');
  if (!cleaned || /\s/.test(cleaned)) return null;
  if (!/^[A-Za-z][A-Za-z'-]{1,34}$/.test(cleaned)) return null;
  return cleaned;
}

export function extractTranslatedEnglishWord(raw: string): string | null {
  const direct = extractLookupEnglishWord(raw);
  if (direct) return direct;
  const stripped = String(raw || '')
    .trim()
    .replace(/^[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
    .replace(/\s+/g, ' ');
  const m = /^(?:a|an|the|to)\s+([A-Za-z][A-Za-z'-]{1,34})$/i.exec(stripped);
  return m && m[1] ? m[1] : null;
}

export function isWordEtymologyEligible(word: string | null | undefined): boolean {
  if (!word) return false;
  if (word.length < 3) return false;
  if (/^[A-Z]{2,6}$/.test(word)) return false;
  return true;
}

export function loadEtymologyExpandedPref(): boolean {
  try {
    const val = window.localStorage.getItem(ETYMOLOGY_EXPANDED_STORAGE_KEY);
    return val !== '0';
  } catch {
    return true;
  }
}

export function saveEtymologyExpandedPref(expanded: boolean): void {
  try {
    window.localStorage.setItem(ETYMOLOGY_EXPANDED_STORAGE_KEY, expanded ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent<boolean>(ETYMOLOGY_PREF_EVENT, { detail: expanded }));
  } catch {
    // ignore event errors
  }
}

export function subscribeEtymologyExpandedPref(listener: (expanded: boolean) => void): () => void {
  const onCustom = (e: Event) => {
    const ce = e as CustomEvent<boolean>;
    if (typeof ce.detail === 'boolean') listener(ce.detail);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === ETYMOLOGY_EXPANDED_STORAGE_KEY) {
      listener(e.newValue === '1');
    }
  };
  window.addEventListener(ETYMOLOGY_PREF_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(ETYMOLOGY_PREF_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}
