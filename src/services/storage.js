const KEYS = {
  savedStories: 'tour-guide-stories-v2',
  legacySaved: 'tour-guide-saved-v1',
  savedPlaces: 'tour-guide-places-v1',
  prefs: 'tour-guide-prefs-v1',
};

const DEFAULT_PREFS = {
  unit: 'mi',
  speed: 1,
  voiceURI: '',
  autoNarrate: false,
  mapStyle: 'voyager',
  radiusMeters: 5000,
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadSavedStories(curatedStories = []) {
  const v2 = readJson(KEYS.savedStories, null);
  if (Array.isArray(v2)) {
    return v2.filter((s) => s && typeof s.id === 'string' && s.title);
  }
  // Migrate v1 index-based bookmarks cleanly
  const v1 = readJson(KEYS.legacySaved, []);
  if (Array.isArray(v1) && v1.length) {
    const migrated = v1
      .filter((i) => Number.isInteger(i) && curatedStories[i])
      .map((i) => curatedStories[i]);
    if (migrated.length) {
      writeJson(KEYS.savedStories, migrated);
      return migrated;
    }
  }
  return [];
}

export function saveStories(stories) {
  return writeJson(KEYS.savedStories, stories);
}

export function loadSavedPlaces() {
  const data = readJson(KEYS.savedPlaces, []);
  return Array.isArray(data) ? data.filter((p) => p && p.id && p.name) : [];
}

export function savePlaces(places) {
  return writeJson(KEYS.savedPlaces, places);
}

export function loadPrefs() {
  return { ...DEFAULT_PREFS, ...readJson(KEYS.prefs, {}) };
}

export function savePrefs(prefs) {
  return writeJson(KEYS.prefs, prefs);
}
