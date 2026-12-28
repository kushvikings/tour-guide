import './styles.css';
import { CURATED_CITIES, CURATED_STORIES, BASE_CATEGORIES } from './data/curated.js';
import {
  searchLocations,
  reverseGeocode,
  fetchDrivingRoute,
  fetchNearbyStories,
  fetchNearbyPlaces,
} from './services/api.js';
import {
  haversineKm,
  formatDistance,
  formatDuration,
  sampleRouteWaypoints,
  estimateReadSeconds,
  googleMapsSearchUrl,
  googleMapsDirectionsUrl,
} from './services/geo.js';
import {
  loadSavedStories,
  saveStories,
  loadSavedPlaces,
  savePlaces,
  loadPrefs,
  savePrefs,
} from './services/storage.js';
import { AudioNarrator } from './services/audio.js';
import { TourMap } from './components/map.js';

const $ = (id) => document.getElementById(id);

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function debounce(fn, ms = 280) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------------------------------------------------------------------------
// App State
// ---------------------------------------------------------------------------
const prefs = loadPrefs();

const state = {
  activeTab: 'explore', // 'explore' | 'places' | 'saved'
  savedSubTab: 'stories', // 'stories' | 'places'
  tripMode: 'sample', // 'sample' | 'custom'
  stops: [...CURATED_CITIES],
  routeStart: 0,
  routeEnd: CURATED_CITIES.length - 1,
  routeGeometry: null, // [[lon, lat], ...]
  routeDistanceMeters: null,
  routeDurationSeconds: null,

  selectedStopId: CURATED_CITIES[2].id, // Nashville
  category: 'All stories',
  currentStory: CURATED_STORIES[4], // Battle of Nashville
  liveStories: [], // Wikipedia stories for active area/route
  liveStoriesLoading: false,
  liveStoriesError: '',
  liveStoriesCenter: null,

  // Nearby restaurants & hotels (shared cache/preview + full tab)
  placesAnchor: {
    name: CURATED_CITIES[2].name,
    state: CURATED_CITIES[2].state,
    lat: CURATED_CITIES[2].lat,
    lon: CURATED_CITIES[2].lon,
  },
  placeType: 'restaurant', // 'restaurant' | 'hotel' | 'all'
  placeRadius: prefs.radiusMeters || 5000,
  placeSort: 'distance',
  placeKeyword: '',
  places: [],
  placesLoading: false,
  placesError: '',
  activePlaceId: null,
  quickPreviewType: 'restaurant',
  quickPreviewPlaces: [],
  quickPreviewLoading: false,

  // Persistence
  savedStories: loadSavedStories(CURATED_STORIES),
  savedPlaces: loadSavedPlaces(),

  // GPS
  gpsWatchId: null,
  userPos: null,
  heardStopIds: new Set(),

  // Dialog
  dialogTab: 'sample',
  driveFocusEl: null,
};

let storiesAbort = null;
let placesAbort = null;
let quickPlacesAbort = null;
let routeAbort = null;

// ---------------------------------------------------------------------------
// Maps & Audio
// ---------------------------------------------------------------------------
const exploreMap = new TourMap($('exploreMap'), {
  style: prefs.mapStyle,
  onStopClick: (stop) => handleStopSelection(stop),
  onStoryClick: (story) => selectStory(story, { focusMap: false }),
  onPlaceClick: (place) => {
    state.activePlaceId = place.id;
  },
});

const placesMap = new TourMap($('placesMap'), {
  style: prefs.mapStyle,
  onPlaceClick: (place) => {
    state.activePlaceId = place.id;
    renderPlacesList();
    const card = document.querySelector(`[data-place-card="${CSS.escape(place.id)}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  },
});

const narrator = new AudioNarrator((audioState) => {
  const isPlaying = audioState.playing && !audioState.paused;
  $('player').classList.toggle('speaking', isPlaying);
  $('playBtn').textContent = isPlaying ? 'Ⅱ' : '▶';
  $('playBtn').setAttribute('aria-label', isPlaying ? 'Pause narration' : 'Play narration');
  $('listenBtn').textContent = isPlaying
    ? 'Ⅱ  Pause story'
    : audioState.paused
      ? '▶  Resume story'
      : '▶  Listen to this story';
  $('drivePlay').textContent = isPlaying
    ? 'Ⅱ Pause'
    : audioState.paused
      ? '▶ Resume'
      : '▶ Listen';
  $('playerStatus').textContent = audioState.statusText;
  const pct = `${Math.round((audioState.progress || 0) * 100)}%`;
  $('playerProgressFill').style.width = pct;
  $('driveProgressFill').style.width = pct;
});

narrator.setSpeed(prefs.speed);
narrator.setVoice(prefs.voiceURI);

// ---------------------------------------------------------------------------
// Selectors / Helpers
// ---------------------------------------------------------------------------
function activeStops() {
  if (state.tripMode === 'sample') {
    return state.stops.slice(state.routeStart, state.routeEnd + 1);
  }
  return state.stops;
}

function getSelectedStop() {
  return state.stops.find((s) => s.id === state.selectedStopId) || activeStops()[0] || state.stops[0];
}

function isStopInRoute(stop) {
  if (state.tripMode === 'custom') return true;
  const idx = state.stops.findIndex((s) => s.id === stop.id);
  return idx >= state.routeStart && idx <= state.routeEnd;
}

function allAvailableStories() {
  const routeStopIds = new Set(activeStops().map((s) => s.id));
  const curated =
    state.tripMode === 'sample'
      ? CURATED_STORIES.filter((s) => routeStopIds.has(s.cityId))
      : [];
  const seen = new Set(curated.map((s) => s.id));
  const live = state.liveStories.filter((s) => !seen.has(s.id));
  return [...curated, ...live];
}

function filteredStories() {
  const all = allAvailableStories();
  if (state.category === 'All stories') return all;
  if (state.category === 'Nearby live') return all.filter((s) => s.isLive);
  return all.filter((s) => s.cat === state.category);
}

function isStorySaved(id) {
  return state.savedStories.some((s) => s.id === id);
}

function isPlaceSaved(id) {
  return state.savedPlaces.some((p) => p.id === id);
}

function setStatus(msg) {
  $('locationStatus').textContent = msg;
}

function updateMapStyleButton() {
  const labels = { voyager: 'Map: Warm', light: 'Map: Light', osm: 'Map: Topo' };
  $('mapStyleBtn').textContent = labels[prefs.mapStyle] || 'Map: Warm';
}

function updateUnitToggle() {
  $('unitToggle').textContent = prefs.unit;
}

// ---------------------------------------------------------------------------
// Data Loading (OSRM Route, Wikipedia Stories, Overpass Places)
// ---------------------------------------------------------------------------
async function loadRouteGeometry() {
  routeAbort?.abort();
  routeAbort = new AbortController();
  const stops = activeStops();
  if (stops.length < 2) {
    state.routeGeometry = null;
    state.routeDistanceMeters = null;
    state.routeDurationSeconds = null;
    renderRouteSummary();
    exploreMap.renderRoute(null, stops);
    return;
  }
  const route = await fetchDrivingRoute(stops, routeAbort.signal).catch(() => null);
  if (route) {
    state.routeGeometry = route.coordinates;
    state.routeDistanceMeters = route.distanceMeters;
    state.routeDurationSeconds = route.durationSeconds;
  } else {
    state.routeGeometry = null;
    state.routeDistanceMeters = null;
    state.routeDurationSeconds = null;
  }
  renderRouteSummary();
  exploreMap.renderRoute(state.routeGeometry, stops);
}

async function loadLiveStoriesForPoint(anchor, { autoSelectIfNoCurated = false, quiet = false } = {}) {
  storiesAbort?.abort();
  storiesAbort = new AbortController();
  state.liveStoriesLoading = true;
  state.liveStoriesError = '';
  state.liveStoriesCenter = { ...anchor };
  renderLiveStories();

  if (!quiet) {
    setStatus(`Discovering Wikipedia stories near ${anchor.name}…`);
  }

  try {
    const fetched = await fetchNearbyStories({
      lat: anchor.lat,
      lon: anchor.lon,
      cityName: anchor.name,
      state: anchor.state || '',
      radiusMeters: 10000,
      limit: 16,
      signal: storiesAbort.signal,
    });
    state.liveStories = fetched;
    state.liveStoriesLoading = false;

    if (autoSelectIfNoCurated && fetched.length) {
      selectStory(fetched[0], { focusMap: false });
    }
    if (!quiet) {
      setStatus(
        fetched.length
          ? `Found ${fetched.length} location-based stories near ${anchor.name}.`
          : `No nearby Wikipedia articles found within 10 km of ${anchor.name}.`
      );
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    state.liveStoriesLoading = false;
    state.liveStoriesError = err.message || 'Could not load nearby stories right now.';
    if (!quiet) {
      setStatus(`Live stories unavailable right now — showing curated stops.`);
    }
  }

  renderFilters();
  renderLiveStories();
  exploreMap.renderLiveStories(state.liveStories, state.currentStory?.id);
}

async function loadQuickPlacesPreview(anchor, type = state.quickPreviewType) {
  quickPlacesAbort?.abort();
  quickPlacesAbort = new AbortController();
  state.quickPreviewType = type;
  state.quickPreviewLoading = true;
  renderQuickPlaces();

  try {
    const items = await fetchNearbyPlaces({
      lat: anchor.lat,
      lon: anchor.lon,
      type,
      radiusMeters: 4000,
      signal: quickPlacesAbort.signal,
    });
    state.quickPreviewPlaces = items.slice(0, 4);
    state.quickPreviewLoading = false;
    renderQuickPlaces();
    // Show light preview pins on the Explore map too when user toggled them
    if (state.activeTab === 'explore' && items.length) {
      exploreMap.renderPlaces(items.slice(0, 12), state.activePlaceId);
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    state.quickPreviewLoading = false;
    state.quickPreviewPlaces = [];
    renderQuickPlaces();
  }
}

async function loadPlacesSearch({ fitMap = true } = {}) {
  placesAbort?.abort();
  placesAbort = new AbortController();
  const anchor = state.placesAnchor;
  state.placesLoading = true;
  state.placesError = '';
  state.places = [];
  state.activePlaceId = null;
  const kindLabel = state.placeType === 'hotel' ? 'hotels & stays' : state.placeType === 'restaurant' ? 'restaurants & cafes' : 'places';
  $('placesStatus').textContent = `Searching OpenStreetMap for real ${kindLabel} near ${anchor.name}…`;
  placesMap.renderPlaces([], null);
  renderPlacesViewMeta();
  renderPlacesList();

  try {
    const items = await fetchNearbyPlaces({
      lat: anchor.lat,
      lon: anchor.lon,
      type: state.placeType,
      radiusMeters: state.placeRadius,
      signal: placesAbort.signal,
    });
    state.places = items;
    state.placesLoading = false;
    state.activePlaceId = items[0]?.id || null;
    $('placesStatus').textContent = items.length
      ? `Found ${items.length} real OpenStreetMap ${state.placeType === 'hotel' ? 'stays' : state.placeType === 'restaurant' ? 'restaurants & cafes' : 'places'} near ${anchor.name}.`
      : `No ${state.placeType === 'all' ? 'places' : state.placeType + 's'} found within ${formatDistance(state.placeRadius / 1000, prefs.unit)}. Try widening the radius.`;
  } catch (err) {
    if (err.name === 'AbortError') return;
    state.placesLoading = false;
    state.places = [];
    state.placesError =
      'OpenStreetMap Overpass is temporarily busy. Try again in a moment or use the Google Maps links on the right.';
    $('placesStatus').textContent = state.placesError;
  }

  renderPlacesList();
  placesMap.renderPlaces(filteredAndSortedPlaces(), state.activePlaceId);
  if (fitMap) {
    const pts = [{ lat: anchor.lat, lon: anchor.lon }, ...filteredAndSortedPlaces().slice(0, 20)];
    placesMap.fitPoints(pts, [40, 40], 15);
  }
}

function filteredAndSortedPlaces() {
  const kw = state.placeKeyword.trim().toLowerCase();
  let list = state.places.filter((p) => {
    if (!kw) return true;
    return `${p.name} ${p.label} ${p.cuisine} ${p.address}`.toLowerCase().includes(kw);
  });
  if (state.placeSort === 'name') {
    list = [...list].sort((a, b) => a.name.localeCompare(b.name));
  } else if (state.placeSort === 'info') {
    list = [...list].sort((a, b) => b.infoScore - a.infoScore || a.distanceKm - b.distanceKm);
  } else {
    list = [...list].sort((a, b) => a.distanceKm - b.distanceKm);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
function selectStory(story, { focusMap = true } = {}) {
  if (!story) return;
  narrator.stop();
  state.currentStory = story;
  if (story.cityId && state.stops.some((s) => s.id === story.cityId)) {
    state.selectedStopId = story.cityId;
  }
  renderStoryPanel();
  renderStops();
  renderLiveStories();
  exploreMap.renderStops(state.stops, state.selectedStopId, isStopInRoute);
  exploreMap.renderLiveStories(state.liveStories, story.id);
  if (focusMap && story.lat != null && story.lon != null) {
    exploreMap.focusPoint(story.lat, story.lon, story.isLive ? 14 : 11);
  }
}

function handleStopSelection(stop) {
  if (!stop) return;
  if (!isStopInRoute(stop)) {
    setStatus('This town is outside your selected trip. Click Edit trip to include it.');
    return;
  }
  state.selectedStopId = stop.id;
  state.placesAnchor = {
    name: stop.name,
    state: stop.state || '',
    lat: stop.lat,
    lon: stop.lon,
  };
  $('placesAreaInput').value = [stop.name, stop.state].filter(Boolean).join(', ');

  const curatedForStop = CURATED_STORIES.filter((s) => s.cityId === stop.id);
  const matchingCurated = curatedForStop.filter(
    (s) => state.category === 'All stories' || s.cat === state.category
  );

  if (matchingCurated.length) {
    selectStory(matchingCurated[0], { focusMap: false });
  } else if (curatedForStop.length) {
    selectStory(curatedForStop[0], { focusMap: false });
  }

  exploreMap.focusPoint(stop.lat, stop.lon, 11);
  exploreMap.renderStops(state.stops, state.selectedStopId, isStopInRoute);
  renderStops();
  renderQuickPlaces();

  loadLiveStoriesForPoint(stop, {
    autoSelectIfNoCurated: curatedForStop.length === 0,
  });
  loadQuickPlacesPreview(stop, state.quickPreviewType);
}

function stepStory(dir = 1) {
  const list = filteredStories();
  if (!list.length) return;
  let idx = list.findIndex((s) => s.id === state.currentStory?.id);
  if (idx < 0) idx = dir > 0 ? -1 : 0;
  const next = list[(idx + dir + list.length) % list.length];
  selectStory(next, { focusMap: true });
}

function jumpToLocation(loc) {
  if (!loc) return;
  const newStop = {
    id: `custom-${loc.lat.toFixed(3)}-${loc.lon.toFixed(3)}`,
    name: loc.name,
    state: loc.state || loc.country || '',
    lat: loc.lat,
    lon: loc.lon,
    isCurated: false,
  };

  state.tripMode = 'custom';
  state.stops = [newStop];
  state.routeStart = 0;
  state.routeEnd = 0;
  state.routeGeometry = null;
  state.routeDistanceMeters = null;
  state.routeDurationSeconds = null;
  state.selectedStopId = newStop.id;
  state.category = 'All stories';
  state.placesAnchor = {
    name: newStop.name,
    state: newStop.state,
    lat: newStop.lat,
    lon: newStop.lon,
  };
  $('placesAreaInput').value = [newStop.name, newStop.state].filter(Boolean).join(', ');

  exploreMap.renderRoute(null, state.stops);
  exploreMap.renderStops(state.stops, newStop.id, () => true);
  exploreMap.focusPoint(newStop.lat, newStop.lon, 12);
  renderRouteSummary();
  renderStops();
  renderQuickPlaces();

  loadLiveStoriesForPoint(newStop, { autoSelectIfNoCurated: true });
  loadQuickPlacesPreview(newStop, state.quickPreviewType);
}

function switchTab(tabName) {
  state.activeTab = tabName;
  $('exploreView').classList.toggle('hidden', tabName !== 'explore');
  $('placesView').classList.toggle('hidden', tabName !== 'places');
  $('savedView').classList.toggle('hidden', tabName !== 'saved');
  $('exploreTab').classList.toggle('active', tabName === 'explore');
  $('placesTab').classList.toggle('active', tabName === 'places');
  $('savedTab').classList.toggle('active', tabName === 'saved');

  if (tabName === 'explore') {
    setTimeout(() => exploreMap.invalidate(), 50);
  } else if (tabName === 'places') {
    setTimeout(() => {
      placesMap.invalidate();
      if (!state.places.length && !state.placesLoading) {
        loadPlacesSearch({ fitMap: true });
      } else {
        placesMap.renderPlaces(filteredAndSortedPlaces(), state.activePlaceId);
      }
    }, 60);
  } else if (tabName === 'saved') {
    renderSaved();
  }
}

function openPlacesFor(type) {
  state.placeType = type;
  const stop = getSelectedStop();
  if (stop) {
    state.placesAnchor = {
      name: stop.name,
      state: stop.state || '',
      lat: stop.lat,
      lon: stop.lon,
    };
    $('placesAreaInput').value = [stop.name, stop.state].filter(Boolean).join(', ');
  }
  document.querySelectorAll('[data-place-type]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.placeType === type);
  });
  switchTab('places');
  loadPlacesSearch({ fitMap: true });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderRouteSummary() {
  const stops = activeStops();
  const isSample = state.tripMode === 'sample';
  if (stops.length === 1) {
    $('routeName').textContent = `${stops[0].name}${stops[0].state ? `, ${stops[0].state}` : ''}`;
    $('routeSub').textContent = 'Custom location · Exploring nearby stories, dining & stays';
    $('mapLabelText').textContent = 'EXPLORING LOCATION';
    $('mapCount').textContent = stops[0].name;
    return;
  }
  const first = stops[0];
  const last = stops[stops.length - 1];
  $('routeName').textContent = `${first.name} → ${last.name}`;
  const distText = state.routeDistanceMeters
    ? `${formatDistance(state.routeDistanceMeters / 1000, prefs.unit)} · ~${formatDuration(state.routeDurationSeconds)} drive`
    : 'Explore at your own pace';
  $('routeSub').textContent = `${stops.length} ${isSample ? 'curated' : 'route'} stops · ${distText}`;
  $('mapLabelText').textContent = isSample ? 'SAMPLE ROAD TRIP' : 'CUSTOM ROAD TRIP';
  $('mapCount').textContent = `${stops.length} stops`;
}

function renderFilters() {
  const available = allAvailableStories();
  const counts = {};
  available.forEach((s) => {
    counts[s.cat] = (counts[s.cat] || 0) + 1;
  });
  const liveCount = available.filter((s) => s.isLive).length;

  $('filters').innerHTML = BASE_CATEGORIES.map((cat) => {
    let badge = '';
    if (cat === 'All stories') badge = ` (${available.length})`;
    else if (cat === 'Nearby live' && liveCount) badge = ` (${liveCount})`;
    else if (counts[cat]) badge = ` (${counts[cat]})`;
    return `<button class="chip ${cat === state.category ? 'selected' : ''}" type="button" data-cat="${esc(cat)}" aria-pressed="${cat === state.category}">${esc(cat)}${badge}</button>`;
  }).join('');

  $('filters').querySelectorAll('[data-cat]').forEach((btn) => {
    btn.onclick = () => {
      state.category = btn.dataset.cat;
      const list = filteredStories();
      if (list.length) {
        const currentStillMatches = list.some((s) => s.id === state.currentStory?.id);
        if (!currentStillMatches) {
          selectStory(list[0], { focusMap: true });
        }
      } else {
        setStatus(`No ${state.category.toLowerCase()} stories here yet. Try discovering nearby stories.`);
      }
      renderFilters();
      renderStops();
      renderLiveStories();
    };
  });
}

function renderStops() {
  const stops = activeStops();
  $('stopsHeading').textContent = stops.length === 1 ? 'Selected town' : 'Along the way';
  $('stops').innerHTML = stops
    .map((stop, i) => {
      const curatedCount = CURATED_STORIES.filter((s) => s.cityId === stop.id).length;
      const isActive = stop.id === state.selectedStopId;
      const subText = curatedCount
        ? `${curatedCount} ${curatedCount === 1 ? 'curated story' : 'curated stories'}`
        : isActive && state.liveStories.length
          ? `${state.liveStories.length} live stories`
          : 'Tap to discover stories';
      return `<button class="stop-card ${isActive ? 'current' : ''}" type="button" data-stop-id="${esc(stop.id)}">
        <span class="num">${String(i + 1).padStart(2, '0')} / ${esc((stop.state || 'STOP').toUpperCase())}</span>
        <b>${esc(stop.name)} ↗</b>
        <small>${esc(subText)}</small>
      </button>`;
    })
    .join('');

  $('stops').querySelectorAll('[data-stop-id]').forEach((btn) => {
    btn.onclick = () => {
      const stop = state.stops.find((s) => s.id === btn.dataset.stopId);
      handleStopSelection(stop);
    };
  });

  const matchingCount = filteredStories().length;
  $('stopCount').textContent = `${matchingCount} ${matchingCount === 1 ? 'story' : 'stories'}`;
}

function renderLiveStories() {
  const center = state.liveStoriesCenter || getSelectedStop();
  $('liveStoriesSub').textContent = center
    ? `Live Wikipedia discoveries near ${center.name}${center.state ? `, ${center.state}` : ''}`
    : 'Live Wikipedia discoveries near your selected location';

  if (state.liveStoriesLoading) {
    $('liveStories').innerHTML = `<div class="loading-box"><span class="spinner"></span><span>Finding real location-based stories near ${esc(center?.name || 'this spot')}…</span></div>`;
    return;
  }

  if (state.liveStoriesError) {
    $('liveStories').innerHTML = `<div class="empty">${esc(state.liveStoriesError)} Curated stories remain available above.</div>`;
    return;
  }

  const list = state.liveStories.filter((s) => {
    if (state.category === 'All stories' || state.category === 'Nearby live') return true;
    return s.cat === state.category;
  });

  if (!list.length) {
    $('liveStories').innerHTML = `<div class="empty">No matching live stories for "${esc(state.category)}" here. Switch to All stories or click Refresh.</div>`;
    return;
  }

  $('liveStories').innerHTML = list
    .map((s) => {
      const isCurrent = s.id === state.currentStory?.id;
      const dist = s.distanceKm != null ? formatDistance(s.distanceKm, prefs.unit) : '';
      return `<button class="live-story-card ${isCurrent ? 'current' : ''}" type="button" data-live-id="${esc(s.id)}">
        <div class="live-story-top">
          <span>${esc(s.cat)}</span>
          <span>${esc(dist ? `${dist} away` : 'Nearby')}</span>
        </div>
        <h3>${esc(s.title)}</h3>
        <p>${esc(s.text)}</p>
      </button>`;
    })
    .join('');

  $('liveStories').querySelectorAll('[data-live-id]').forEach((btn) => {
    btn.onclick = () => {
      const story = state.liveStories.find((s) => s.id === btn.dataset.liveId);
      if (story) selectStory(story, { focusMap: true });
    };
  });
}

function renderStoryPanel() {
  const s = state.currentStory;
  if (!s) return;

  $('storyTag').textContent = s.cat;
  $('storyLiveBadge').classList.toggle('hidden', !s.isLive);

  const locParts = [s.cityName?.toUpperCase(), s.state?.toUpperCase()].filter(Boolean);
  if (s.isLive && s.distanceKm != null) {
    locParts.push(`${formatDistance(s.distanceKm, prefs.unit)} AWAY`);
  }
  $('storyCity').textContent = locParts.join(' / ');
  $('storyTitle').textContent = s.title;
  $('storyText').textContent = s.text;

  const secs = estimateReadSeconds(s.title, s.text);
  $('storyMeta').textContent = `~${secs} seconds · ${s.isLive ? 'Live Wikipedia story' : 'Curated story'}`;
  $('source').innerHTML = `Learn more: <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.source)} ↗</a>`;

  // Thumbnail or iconic landscape SVG fallback
  const img = $('storyImg');
  const svg = $('storyFallbackSvg');
  if (s.thumbnail) {
    img.src = s.thumbnail;
    img.alt = s.title;
    img.classList.remove('hidden');
    svg.classList.add('hidden');
    img.onerror = () => {
      img.classList.add('hidden');
      svg.classList.remove('hidden');
    };
  } else {
    img.removeAttribute('src');
    img.classList.add('hidden');
    svg.classList.remove('hidden');
  }

  const saved = isStorySaved(s.id);
  $('saveBtn').textContent = saved ? '★' : '☆';
  $('saveBtn').setAttribute('aria-label', saved ? 'Remove saved story' : 'Save story');
  $('saveBtn').setAttribute('aria-pressed', String(saved));

  $('playerTitle').textContent = s.title;
  $('driveTitle').textContent = s.title;
  $('driveCity').textContent = [s.cityName, s.state, s.cat].filter(Boolean).join(' · ');
}

function renderQuickPlaces() {
  const stop = getSelectedStop();
  $('quickPlacesCity').textContent = stop?.name || state.placesAnchor.name;
  const label = state.quickPreviewType === 'hotel' ? 'Hotels & stays' : 'Restaurants & cafes';
  $('quickPlacesTitle').innerHTML = `${label} near <b>${esc(stop?.name || state.placesAnchor.name)}</b>`;

  if (state.quickPreviewLoading) {
    $('quickPlacesList').innerHTML = `<div style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);padding:6px 0;"><span class="spinner"></span>Loading nearby ${label.toLowerCase()}…</div>`;
    return;
  }

  if (!state.quickPreviewPlaces.length) {
    $('quickPlacesList').innerHTML = `<div style="font-size:12px;color:var(--muted);padding:4px 0;">Click <b>Find restaurants</b> or <b>Find hotels</b> to search this area live.</div>`;
    return;
  }

  $('quickPlacesList').innerHTML = state.quickPreviewPlaces
    .map(
      (p) => `<button class="quick-place-row" type="button" data-quick-place="${esc(p.id)}">
        <div>
          <strong>${esc(p.name)}</strong>
          <small>${esc([p.label, p.cuisine].filter(Boolean).join(' · '))}</small>
        </div>
        <span class="quick-place-dist">${esc(formatDistance(p.distanceKm, prefs.unit))}</span>
      </button>`
    )
    .join('');

  $('quickPlacesList').querySelectorAll('[data-quick-place]').forEach((btn) => {
    btn.onclick = () => {
      const place = state.quickPreviewPlaces.find((p) => p.id === btn.dataset.quickPlace);
      if (place) {
        state.activePlaceId = place.id;
        exploreMap.focusPoint(place.lat, place.lon, 16);
        exploreMap.renderPlaces([place, ...state.quickPreviewPlaces.filter((x) => x.id !== place.id)], place.id);
      }
    };
  });
}

function renderPlacesViewMeta() {
  const anchor = state.placesAnchor;
  $('placesMapLabel').textContent = `⌖  ${anchor.name}${anchor.state ? `, ${anchor.state}` : ''} · ${formatDistance(state.placeRadius / 1000, prefs.unit)} radius`;
  $('extGoogleFood').href = googleMapsSearchUrl(`restaurants in ${anchor.name} ${anchor.state || ''}`, anchor.lat, anchor.lon);
  $('extGoogleHotel').href = googleMapsSearchUrl(`hotels in ${anchor.name} ${anchor.state || ''}`, anchor.lat, anchor.lon);
}

function renderPlacesList() {
  renderPlacesViewMeta();
  if (state.placesLoading) {
    $('placesList').innerHTML = `<div class="loading-box"><span class="spinner"></span><span>Searching OpenStreetMap for real ${state.placeType === 'hotel' ? 'hotels & stays' : state.placeType === 'restaurant' ? 'restaurants & cafes' : 'places'} near ${esc(state.placesAnchor.name)}…</span></div>`;
    return;
  }

  const list = filteredAndSortedPlaces();
  placesMap.renderPlaces(list, state.activePlaceId);

  if (!list.length) {
    $('placesList').innerHTML = `<div class="empty">${esc(state.placesError || 'No listings match your current filter or radius. Try expanding the radius or clearing the keyword filter.')}</div>`;
    return;
  }

  $('placesList').innerHTML = list
    .map((p) => {
      const saved = isPlaceSaved(p.id);
      const isHotel = p.group === 'hotel';
      const isActive = p.id === state.activePlaceId;
      return `<article class="place-card ${isActive ? 'active' : ''}" data-place-card="${esc(p.id)}">
        <div class="place-card-head">
          <div>
            <span class="place-badge ${isHotel ? 'hotel' : 'food'}">${esc(p.label)}${p.cuisine ? ` · ${esc(p.cuisine)}` : ''}</span>
            <h3>${esc(p.name)}</h3>
          </div>
          <span class="place-dist">${esc(formatDistance(p.distanceKm, prefs.unit))}</span>
        </div>
        <div class="place-details">
          ${p.address ? `<span>${esc(p.address)}</span>` : ''}
          ${p.hours ? `<span>Hours: ${esc(p.hours)}</span>` : ''}
          ${p.phone ? `<span>Phone: ${esc(p.phone)}</span>` : ''}
        </div>
        ${p.badges.length ? `<div class="place-badges-row">${p.badges.map((b) => `<span class="mini-tag">${esc(b)}</span>`).join('')}</div>` : ''}
        <div class="place-actions">
          <button class="secondary btn-compact" type="button" data-focus-place="${esc(p.id)}">◎ Show on map</button>
          <button class="secondary btn-compact" type="button" data-save-place="${esc(p.id)}">${saved ? '★ Saved' : '☆ Save'}</button>
          ${p.website ? `<a class="secondary btn-compact" href="${esc(p.website)}" target="_blank" rel="noopener">Website ↗</a>` : ''}
          <a class="primary btn-compact" href="${esc(googleMapsDirectionsUrl(p.lat, p.lon, p.name))}" target="_blank" rel="noopener">Directions ↗</a>
        </div>
      </article>`;
    })
    .join('');

  $('placesList').querySelectorAll('[data-focus-place]').forEach((btn) => {
    btn.onclick = () => {
      const p = state.places.find((x) => x.id === btn.dataset.focusPlace);
      if (p) {
        state.activePlaceId = p.id;
        placesMap.focusPoint(p.lat, p.lon, 16);
        renderPlacesList();
      }
    };
  });

  $('placesList').querySelectorAll('[data-save-place]').forEach((btn) => {
    btn.onclick = () => {
      const p = state.places.find((x) => x.id === btn.dataset.savePlace);
      if (!p) return;
      if (isPlaceSaved(p.id)) {
        state.savedPlaces = state.savedPlaces.filter((x) => x.id !== p.id);
      } else {
        state.savedPlaces = [p, ...state.savedPlaces];
      }
      savePlaces(state.savedPlaces);
      updateSavedCounts();
      renderPlacesList();
    };
  });
}

function updateSavedCounts() {
  const total = state.savedStories.length + state.savedPlaces.length;
  $('savedCount').textContent = total;
  $('savedStoriesCount').textContent = state.savedStories.length;
  $('savedPlacesCount').textContent = state.savedPlaces.length;
}

function renderSaved() {
  updateSavedCounts();
  $('savedStoriesSeg').classList.toggle('active', state.savedSubTab === 'stories');
  $('savedPlacesSeg').classList.toggle('active', state.savedSubTab === 'places');

  if (state.savedSubTab === 'places') {
    if (!state.savedPlaces.length) {
      $('savedList').innerHTML = `<div class="empty">No saved restaurants or hotels yet. Open <b>Dining &amp; Stays</b> to bookmark favorite stops along your drive.</div>`;
      return;
    }
    $('savedList').innerHTML = state.savedPlaces
      .map(
        (p) => `<article class="saved-card">
          <span class="eyebrow">${esc(p.label)}${p.cuisine ? ` · ${esc(p.cuisine)}` : ''}</span>
          <h3>${esc(p.name)}</h3>
          <p>${esc(p.address || 'Saved OpenStreetMap listing')}${p.hours ? `<br>${esc(p.hours)}` : ''}</p>
          <div class="saved-actions">
            <a class="primary btn-compact" style="text-decoration:none" href="${esc(googleMapsDirectionsUrl(p.lat, p.lon, p.name))}" target="_blank" rel="noopener">Directions ↗</a>
            ${p.website ? `<a class="secondary btn-compact" style="text-decoration:none" href="${esc(p.website)}" target="_blank" rel="noopener">Website ↗</a>` : ''}
            <button class="secondary btn-compact" type="button" data-remove-place="${esc(p.id)}">Remove</button>
          </div>
        </article>`
      )
      .join('');

    $('savedList').querySelectorAll('[data-remove-place]').forEach((btn) => {
      btn.onclick = () => {
        state.savedPlaces = state.savedPlaces.filter((p) => p.id !== btn.dataset.removePlace);
        savePlaces(state.savedPlaces);
        renderSaved();
      };
    });
    return;
  }

  if (!state.savedStories.length) {
    $('savedList').innerHTML = `<div class="empty">Your next discovery belongs here. Tap ☆ on any curated or live location-based story to save it.</div>`;
    return;
  }

  $('savedList').innerHTML = state.savedStories
    .map(
      (s) => `<article class="saved-card">
        <span class="eyebrow">${esc(s.cityName || 'Story')} · ${esc(s.cat)}${s.isLive ? ' · Live' : ''}</span>
        <h3>${esc(s.title)}</h3>
        <p>${esc(s.text)}</p>
        <div class="saved-actions">
          <button class="primary btn-compact" type="button" data-open-story="${esc(s.id)}">Open story</button>
          <button class="secondary btn-compact" type="button" data-remove-story="${esc(s.id)}">Remove</button>
        </div>
      </article>`
    )
    .join('');

  $('savedList').querySelectorAll('[data-open-story]').forEach((btn) => {
    btn.onclick = () => {
      const s = state.savedStories.find((x) => x.id === btn.dataset.openStory);
      if (!s) return;
      switchTab('explore');
      if (s.cityId && state.tripMode === 'sample') {
        const idx = state.stops.findIndex((st) => st.id === s.cityId);
        if (idx >= 0) {
          state.routeStart = Math.min(state.routeStart, idx);
          state.routeEnd = Math.max(state.routeEnd, idx);
          renderRouteSummary();
          loadRouteGeometry();
        }
      }
      selectStory(s, { focusMap: true });
    };
  });

  $('savedList').querySelectorAll('[data-remove-story]').forEach((btn) => {
    btn.onclick = () => {
      state.savedStories = state.savedStories.filter((s) => s.id !== btn.dataset.removeStory);
      saveStories(state.savedStories);
      renderSaved();
      renderStoryPanel();
    };
  });
}

// ---------------------------------------------------------------------------
// Autocomplete Helper
// ---------------------------------------------------------------------------
function bindAutocomplete(inputEl, listEl, onPick) {
  let reqId = 0;
  const doSearch = debounce(async () => {
    const q = inputEl.value.trim();
    if (q.length < 2) {
      listEl.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }
    const id = ++reqId;
    try {
      const results = await searchLocations(q);
      if (id !== reqId) return;
      if (!results.length) {
        listEl.classList.add('hidden');
        return;
      }
      listEl.innerHTML = results
        .map(
          (r, i) => `<button class="auto-item" type="button" role="option" data-auto-idx="${i}">
            <b>${esc(r.name)}</b>
            <small>${esc(r.display)}</small>
          </button>`
        )
        .join('');
      listEl.classList.remove('hidden');
      listEl.querySelectorAll('[data-auto-idx]').forEach((btn) => {
        btn.onclick = () => {
          const picked = results[Number(btn.dataset.autoIdx)];
          inputEl.value = [picked.name, picked.state].filter(Boolean).join(', ');
          listEl.classList.add('hidden');
          onPick(picked);
        };
      });
    } catch {
      listEl.classList.add('hidden');
    }
  }, 260);

  inputEl.addEventListener('input', doSearch);
  document.addEventListener('click', (e) => {
    if (!inputEl.contains(e.target) && !listEl.contains(e.target)) {
      listEl.classList.add('hidden');
    }
  });
}

// ---------------------------------------------------------------------------
// GPS Tracking
// ---------------------------------------------------------------------------
function stopGPS() {
  if (state.gpsWatchId !== null) {
    navigator.geolocation.clearWatch(state.gpsWatchId);
    state.gpsWatchId = null;
  }
  $('gpsBtn').textContent = '⌖ Use my location';
}

function toggleGPS() {
  if (state.gpsWatchId !== null) {
    stopGPS();
    setStatus('Location tracking stopped.');
    return;
  }
  if (!navigator.geolocation) {
    setStatus('Location is unavailable in this browser. Search any town or use Next stop.');
    return;
  }
  setStatus('Waiting for location permission…');
  $('gpsBtn').textContent = '◉ Stop location';

  let didInitialCenter = false;
  state.gpsWatchId = navigator.geolocation.watchPosition(
    async (pos) => {
      const here = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      };
      state.userPos = here;
      exploreMap.renderUserLocation(here);
      placesMap.renderUserLocation(here);

      const closest = activeStops()
        .map((s) => ({ stop: s, km: haversineKm(here, s) }))
        .sort((a, b) => a.km - b.km)[0];

      if (closest) {
        setStatus(
          `GPS active · ${closest.stop.name} is ${formatDistance(closest.km, prefs.unit)} away.`
        );
      }

      // First GPS fix: if far from the sample route, discover real stories around user's real position!
      if (!didInitialCenter) {
        didInitialCenter = true;
        if (!closest || closest.km > 40) {
          const rev = await reverseGeocode(here.lat, here.lon);
          const anchor = rev || { name: 'Your area', state: '', lat: here.lat, lon: here.lon };
          state.placesAnchor = anchor;
          exploreMap.focusPoint(here.lat, here.lon, 13);
          loadLiveStoriesForPoint(anchor, { autoSelectIfNoCurated: true });
          loadQuickPlacesPreview(anchor, state.quickPreviewType);
          return;
        }
      }

      // Proximity auto-story trigger
      if (closest && closest.km <= 25 && !state.heardStopIds.has(closest.stop.id)) {
        state.heardStopIds.add(closest.stop.id);
        handleStopSelection(closest.stop);
        setStatus(`Near ${closest.stop.name} · Story ready.`);
        if (prefs.autoNarrate && state.currentStory) {
          narrator.play(state.currentStory);
        }
      }
    },
    (err) => {
      stopGPS();
      setStatus(
        err.code === 1
          ? 'Location permission declined or blocked. Search any city or explore the demo stops.'
          : 'Could not read your location right now. Try again or search any town.'
      );
    },
    { enableHighAccuracy: false, maximumAge: 30000, timeout: 15000 }
  );
}

// ---------------------------------------------------------------------------
// Voice List Setup
// ---------------------------------------------------------------------------
function populateVoices() {
  const select = $('voiceSelect');
  const voices = narrator.getVoices();
  if (!voices.length) return;
  select.innerHTML =
    `<option value="">Default voice</option>` +
    voices
      .map(
        (v) =>
          `<option value="${esc(v.voiceURI)}" ${v.voiceURI === prefs.voiceURI ? 'selected' : ''}>${esc(v.name.replace(/Microsoft |Google /g, ''))}</option>`
      )
      .join('');
}

// ---------------------------------------------------------------------------
// Event Wiring
// ---------------------------------------------------------------------------
$('exploreTab').onclick = () => switchTab('explore');
$('placesTab').onclick = () => switchTab('places');
$('savedTab').onclick = () => switchTab('saved');

$('savedStoriesSeg').onclick = () => {
  state.savedSubTab = 'stories';
  renderSaved();
};
$('savedPlacesSeg').onclick = () => {
  state.savedSubTab = 'places';
  renderSaved();
};

$('unitToggle').onclick = () => {
  prefs.unit = prefs.unit === 'mi' ? 'km' : 'mi';
  savePrefs(prefs);
  updateUnitToggle();
  renderRouteSummary();
  renderStoryPanel();
  renderLiveStories();
  renderQuickPlaces();
  if (state.activeTab === 'places') renderPlacesList();
};

$('mapStyleBtn').onclick = () => {
  const order = ['voyager', 'light', 'osm'];
  const next = order[(order.indexOf(prefs.mapStyle) + 1) % order.length];
  prefs.mapStyle = next;
  savePrefs(prefs);
  exploreMap.setStyle(next);
  placesMap.setStyle(next);
  updateMapStyleButton();
};

$('mapFitBtn').onclick = () => {
  const pts = activeStops();
  if (pts.length) exploreMap.fitPoints(pts, [48, 48], 13);
};

// Audio Controls
const onListen = () => narrator.toggle(state.currentStory);
$('listenBtn').onclick = onListen;
$('playBtn').onclick = onListen;
$('drivePlay').onclick = onListen;

$('prevBtn').onclick = () => stepStory(-1);
$('skipBtn').onclick = () => stepStory(1);
$('nextStoryBtn').onclick = () => stepStory(1);
$('drivePrev').onclick = () => {
  const resume = narrator.playing && !narrator.paused;
  stepStory(-1);
  if (resume) narrator.play(state.currentStory);
};
$('driveNext').onclick = () => {
  const resume = narrator.playing && !narrator.paused;
  stepStory(1);
  if (resume) narrator.play(state.currentStory);
};

$('speed').value = String(prefs.speed);
$('speed').onchange = () => {
  const speed = Number($('speed').value) || 1;
  prefs.speed = speed;
  savePrefs(prefs);
  narrator.setSpeed(speed);
  if (narrator.playing && !narrator.paused) {
    narrator.play(state.currentStory);
  }
};

$('voiceSelect').onchange = () => {
  prefs.voiceURI = $('voiceSelect').value;
  savePrefs(prefs);
  narrator.setVoice(prefs.voiceURI);
};

$('autoNarrateToggle').checked = Boolean(prefs.autoNarrate);
$('driveAutoNarrate').checked = Boolean(prefs.autoNarrate);
const syncAutoNarrate = (val) => {
  prefs.autoNarrate = val;
  savePrefs(prefs);
  $('autoNarrateToggle').checked = val;
  $('driveAutoNarrate').checked = val;
};
$('autoNarrateToggle').onchange = (e) => syncAutoNarrate(e.target.checked);
$('driveAutoNarrate').onchange = (e) => syncAutoNarrate(e.target.checked);

$('focusStoryMapBtn').onclick = () => {
  if (state.currentStory?.lat != null) {
    exploreMap.focusPoint(state.currentStory.lat, state.currentStory.lon, 14);
  }
};

$('saveBtn').onclick = () => {
  const s = state.currentStory;
  if (!s) return;
  if (isStorySaved(s.id)) {
    state.savedStories = state.savedStories.filter((x) => x.id !== s.id);
  } else {
    state.savedStories = [s, ...state.savedStories];
  }
  const ok = saveStories(state.savedStories);
  if (!ok) setStatus('Saved for this session. Browser storage is unavailable.');
  updateSavedCounts();
  renderStoryPanel();
};

// Quick Restaurants & Hotels buttons
$('foodQuickBtn').onclick = () => openPlacesFor('restaurant');
$('hotelQuickBtn').onclick = () => openPlacesFor('hotel');
$('openPlacesTabBtn').onclick = () => openPlacesFor(state.quickPreviewType);

// Toolbar buttons
$('gpsBtn').onclick = toggleGPS;

$('discoverBtn').onclick = () => {
  const stop = getSelectedStop();
  const anchor = state.userPos && !stop ? { name: 'Your area', state: '', ...state.userPos } : stop;
  if (anchor) {
    loadLiveStoriesForPoint(anchor, { autoSelectIfNoCurated: false });
  }
};

$('refreshStoriesBtn').onclick = () => {
  const center = state.liveStoriesCenter || getSelectedStop();
  if (center) {
    loadLiveStoriesForPoint(center, { autoSelectIfNoCurated: false });
  }
};

$('demoBtn').onclick = () => {
  if (state.gpsWatchId !== null) stopGPS();
  const stops = activeStops();
  if (!stops.length) return;
  const idx = stops.findIndex((s) => s.id === state.selectedStopId);
  const next = stops[(idx + 1) % stops.length];
  handleStopSelection(next);
  setStatus(`Exploring stop: ${next.name}. Click Listen to hear a story.`);
};

// Town Search (Explore)
bindAutocomplete($('townSearchInput'), $('townAutocomplete'), (loc) => {
  jumpToLocation(loc);
});
$('townSearchForm').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('townSearchInput').value.trim();
  if (!q) return;
  $('townAutocomplete').classList.add('hidden');
  setStatus(`Searching for "${q}"…`);
  try {
    const results = await searchLocations(q);
    if (!results.length) {
      setStatus(`No place found for "${q}". Try adding a state or country.`);
      return;
    }
    jumpToLocation(results[0]);
  } catch (err) {
    setStatus(err.message || 'Location search failed. Try again.');
  }
};

// Dining & Stays Area Search
bindAutocomplete($('placesAreaInput'), $('placesAutocomplete'), (loc) => {
  state.placesAnchor = {
    name: loc.name,
    state: loc.state || loc.country || '',
    lat: loc.lat,
    lon: loc.lon,
  };
  loadPlacesSearch({ fitMap: true });
});
$('placesAreaForm').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('placesAreaInput').value.trim();
  if (!q) return;
  $('placesAutocomplete').classList.add('hidden');
  $('placesStatus').textContent = `Finding "${q}"…`;
  try {
    const results = await searchLocations(q);
    if (!results.length) {
      $('placesStatus').textContent = `Could not find "${q}". Try another city or town.`;
      return;
    }
    const r = results[0];
    state.placesAnchor = { name: r.name, state: r.state || r.country || '', lat: r.lat, lon: r.lon };
    loadPlacesSearch({ fitMap: true });
  } catch (err) {
    $('placesStatus').textContent = err.message || 'Area search failed.';
  }
};

document.querySelectorAll('[data-place-type]').forEach((btn) => {
  btn.onclick = () => {
    state.placeType = btn.dataset.placeType;
    document.querySelectorAll('[data-place-type]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    loadPlacesSearch({ fitMap: true });
  };
});

$('placesRadius').value = String(state.placeRadius);
$('placesRadius').onchange = () => {
  state.placeRadius = Number($('placesRadius').value) || 5000;
  prefs.radiusMeters = state.placeRadius;
  savePrefs(prefs);
  loadPlacesSearch({ fitMap: true });
};

$('placesSort').onchange = () => {
  state.placeSort = $('placesSort').value;
  renderPlacesList();
};

$('placesKeywordInput').addEventListener(
  'input',
  debounce(() => {
    state.placeKeyword = $('placesKeywordInput').value;
    renderPlacesList();
  }, 140)
);

// Route Dialog
for (const id of ['startSelect', 'endSelect']) {
  $(id).innerHTML = CURATED_CITIES.map((c, i) => `<option value="${i}">${esc(c.name)}, ${esc(c.state)}</option>`).join('');
}

function setDialogTab(tab) {
  state.dialogTab = tab;
  $('tabSampleTrip').classList.toggle('active', tab === 'sample');
  $('tabCustomTrip').classList.toggle('active', tab === 'custom');
  $('tabSampleTrip').setAttribute('aria-selected', String(tab === 'sample'));
  $('tabCustomTrip').setAttribute('aria-selected', String(tab === 'custom'));
  $('sampleTripPanel').classList.toggle('hidden', tab !== 'sample');
  $('customTripPanel').classList.toggle('hidden', tab !== 'custom');
  $('routeError').textContent = '';
}
$('tabSampleTrip').onclick = () => setDialogTab('sample');
$('tabCustomTrip').onclick = () => setDialogTab('custom');

$('routeBtn').onclick = () => {
  $('startSelect').value = state.tripMode === 'sample' ? state.routeStart : 0;
  $('endSelect').value = state.tripMode === 'sample' ? state.routeEnd : CURATED_CITIES.length - 1;
  $('routeError').textContent = '';
  $('customRouteHint').textContent = '';
  setDialogTab(state.tripMode === 'custom' ? 'custom' : 'sample');
  $('routeDialog').showModal();
};
$('cancelRoute').onclick = () => $('routeDialog').close();

$('applyRoute').onclick = async () => {
  $('routeError').textContent = '';
  if (state.dialogTab === 'sample') {
    const a = Number($('startSelect').value);
    const b = Number($('endSelect').value);
    if (a >= b) {
      $('routeError').textContent = 'Choose a finish after the start in this sample route.';
      return;
    }
    state.tripMode = 'sample';
    state.stops = [...CURATED_CITIES];
    state.routeStart = a;
    state.routeEnd = b;
    state.category = 'All stories';
    state.heardStopIds.clear();
    $('routeDialog').close();

    exploreMap.renderStops(state.stops, state.stops[a].id, isStopInRoute);
    handleStopSelection(state.stops[a]);
    await loadRouteGeometry();
    exploreMap.fitPoints(activeStops(), [46, 46], 10);
    setStatus('Sample trip updated with live OSRM road route.');
    return;
  }

  // Custom road trip between any two cities
  const startQ = $('customStartInput').value.trim();
  const endQ = $('customEndInput').value.trim();
  if (!startQ || !endQ) {
    $('routeError').textContent = 'Enter both a start and a finish location.';
    return;
  }

  $('applyRoute').disabled = true;
  $('customRouteHint').textContent = 'Geocoding route endpoints…';
  try {
    const [startHits, endHits] = await Promise.all([searchLocations(startQ), searchLocations(endQ)]);
    if (!startHits.length || !endHits.length) {
      $('routeError').textContent = 'Could not find one of those locations. Try adding a state or country.';
      $('applyRoute').disabled = false;
      $('customRouteHint').textContent = '';
      return;
    }
    const start = {
      id: `custom-start-${startHits[0].lat.toFixed(3)}`,
      name: startHits[0].name,
      state: startHits[0].state || startHits[0].country || '',
      lat: startHits[0].lat,
      lon: startHits[0].lon,
      isCurated: false,
    };
    const end = {
      id: `custom-end-${endHits[0].lat.toFixed(3)}`,
      name: endHits[0].name,
      state: endHits[0].state || endHits[0].country || '',
      lat: endHits[0].lat,
      lon: endHits[0].lon,
      isCurated: false,
    };

    $('customRouteHint').textContent = 'Calculating driving route & waypoints…';
    const route = await fetchDrivingRoute([start, end]);
    let stops = [start];
    if (route?.coordinates?.length) {
      const mids = sampleRouteWaypoints(route.coordinates, 3);
      const revMids = await Promise.all(mids.map((m) => reverseGeocode(m.lat, m.lon)));
      revMids.forEach((rm, i) => {
        const pt = mids[i];
        stops.push({
          id: `custom-mid-${i}-${pt.lat.toFixed(3)}`,
          name: rm?.name || `Stop ${i + 2}`,
          state: rm?.state || '',
          lat: pt.lat,
          lon: pt.lon,
          isCurated: false,
        });
      });
    }
    stops.push(end);

    state.tripMode = 'custom';
    state.stops = stops;
    state.routeStart = 0;
    state.routeEnd = stops.length - 1;
    state.routeGeometry = route?.coordinates || null;
    state.routeDistanceMeters = route?.distanceMeters || null;
    state.routeDurationSeconds = route?.durationSeconds || null;
    state.category = 'All stories';
    state.heardStopIds.clear();

    $('routeDialog').close();
    renderRouteSummary();
    exploreMap.renderRoute(state.routeGeometry, stops);
    exploreMap.renderStops(stops, start.id, () => true);
    exploreMap.fitPoints(stops, [46, 46], 10);
    handleStopSelection(start);
    setStatus(
      route
        ? `Mapped ${start.name} → ${end.name} (${formatDistance(route.distanceMeters / 1000, prefs.unit)}).`
        : `Trip set: ${start.name} → ${end.name}.`
    );
  } catch (err) {
    $('routeError').textContent = err.message || 'Could not plan route right now.';
  } finally {
    $('applyRoute').disabled = false;
    $('customRouteHint').textContent = '';
  }
};

// Driving Mode
function enterDrive() {
  state.driveFocusEl = document.activeElement;
  $('driveView').classList.remove('hidden');
  $('exitDrive').focus();
}
function exitDrive() {
  $('driveView').classList.add('hidden');
  state.driveFocusEl?.focus?.();
}
$('driveBtn').onclick = enterDrive;
$('exitDrive').onclick = exitDrive;
$('driveView').onkeydown = (e) => {
  if (e.key === 'Escape') exitDrive();
  if (e.key === 'Tab') {
    const btns = [...$('driveView').querySelectorAll('button')];
    const first = btns[0];
    const last = btns[btns.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
};

// Waveform bars
$('wave').innerHTML = Array.from(
  { length: 64 },
  (_, i) => `<i style="height:${6 + ((i * 13) % 21)}px;animation-delay:${(i % 9) * 0.08}s"></i>`
).join('');

// Lifecycle cleanup
window.addEventListener('pagehide', () => {
  narrator.stop();
  stopGPS();
});

if (window.speechSynthesis) {
  populateVoices();
  window.speechSynthesis.onvoiceschanged = populateVoices;
}

// ---------------------------------------------------------------------------
// Initial Boot
// ---------------------------------------------------------------------------
updateUnitToggle();
updateMapStyleButton();
updateSavedCounts();
renderRouteSummary();
renderFilters();
renderStops();
renderStoryPanel();
renderQuickPlaces();

$('placesAreaInput').value = `${state.placesAnchor.name}, ${state.placesAnchor.state}`;
exploreMap.renderRoute(null, state.stops);
exploreMap.renderStops(state.stops, state.selectedStopId, isStopInRoute);
exploreMap.fitPoints(state.stops, [42, 42], 7);

// Hydrate live OSRM road route, Wikipedia stories around Nashville, and restaurant preview
loadRouteGeometry();
loadLiveStoriesForPoint(getSelectedStop(), { quiet: false });
loadQuickPlacesPreview(getSelectedStop(), 'restaurant');
