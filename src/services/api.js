import { haversineKm } from './geo.js';

const cache = new Map();

const OVERPASS_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) throw new DOMException('Aborted', 'AbortError');
    externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

/**
 * Search cities/towns/places via Photon (primary) with Nominatim fallback.
 */
export async function searchLocations(query, signal) {
  const q = (query || '').trim();
  if (q.length < 2) return [];
  const cacheKey = `geo:${q.toLowerCase()}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  // Try Photon first (fast, generous CORS, autocomplete friendly)
  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en`;
    const res = await fetchWithTimeout(url, { signal }, 7000);
    if (res.ok) {
      const data = await res.json();
      const results = (data.features || [])
        .map((f) => {
          const p = f.properties || {};
          const [lon, lat] = f.geometry?.coordinates || [];
          if (lat == null || lon == null) return null;
          const name = p.name || p.city || p.town || p.village || p.county || q;
          const state = p.state || p.region || p.county || p.country || '';
          const country = p.country || '';
          const display = [name, p.city && p.city !== name ? p.city : '', state, country && state !== country ? country : '']
            .filter(Boolean)
            .join(', ');
          return {
            id: `osm-${p.osm_type || 'n'}-${p.osm_id || `${lat}-${lon}`}`,
            name,
            state: state || country,
            country,
            display,
            lat: Number(lat),
            lon: Number(lon),
          };
        })
        .filter(Boolean);
      if (results.length) {
        cache.set(cacheKey, results);
        return results;
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') throw err;
  }

  // Fallback to Nominatim
  const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&q=${encodeURIComponent(q)}`;
  const res = await fetchWithTimeout(nomUrl, { signal, headers: { Accept: 'application/json' } }, 8000);
  if (!res.ok) throw new Error('Location search is temporarily unavailable.');
  const rows = await res.json();
  const mapped = rows.map((r) => {
    const addr = r.address || {};
    const name =
      addr.city ||
      addr.town ||
      addr.village ||
      addr.hamlet ||
      addr.municipality ||
      (r.display_name || '').split(',')[0] ||
      q;
    const state = addr.state || addr.region || addr.county || addr.country || '';
    return {
      id: `nom-${r.place_id}`,
      name,
      state,
      country: addr.country || '',
      display: r.display_name || `${name}, ${state}`,
      lat: Number(r.lat),
      lon: Number(r.lon),
    };
  });
  cache.set(cacheKey, mapped);
  return mapped;
}

export async function reverseGeocode(lat, lon, signal) {
  const key = `rev:${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (cache.has(key)) return cache.get(key);
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&lat=${lat}&lon=${lon}`;
    const res = await fetchWithTimeout(url, { signal, headers: { Accept: 'application/json' } }, 7000);
    if (!res.ok) return null;
    const data = await res.json();
    const addr = data.address || {};
    const name =
      addr.city || addr.town || addr.village || addr.hamlet || addr.suburb || addr.county || 'Nearby town';
    const state = addr.state || addr.region || addr.country || '';
    const result = { name, state, country: addr.country || '', lat, lon };
    cache.set(key, result);
    return result;
  } catch {
    return null;
  }
}

/**
 * Fetch real driving route geometry, distance, and duration from OSRM.
 * Falls back gracefully to null if OSRM is unreachable.
 */
export async function fetchDrivingRoute(points, signal) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const coordsStr = points.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const cacheKey = `osrm:${coordsStr}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson&steps=false`;
    const res = await fetchWithTimeout(url, { signal }, 10000);
    if (!res.ok) return null;
    const data = await res.json();
    const route = data.routes?.[0];
    if (!route?.geometry?.coordinates?.length) return null;
    const result = {
      coordinates: route.geometry.coordinates, // [lon, lat]
      distanceMeters: route.distance,
      durationSeconds: route.duration,
    };
    cache.set(cacheKey, result);
    return result;
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    return null;
  }
}

function classifyStoryCategory(title = '', text = '') {
  const combined = `${title} ${text}`.toLowerCase();
  if (/\b(civil war|confederate|union army|battle of|fort |siege|regiment|gettysburg|shiloh|antietam|monument to.*war|general )\b/.test(combined)) {
    return 'Civil War';
  }
  if (/\b(park|river|lake|mountain|forest|creek|falls|waterfall|valley|island|bridge over|trail|garden|arboretum|wildlife|wetland|cave|gorge|canyon|bay|beach|point state)\b/.test(combined)) {
    return 'Nature';
  }
  if (/\b(born|died|musician|singer|artist|author|poet|president|governor|architect|actor|actress|baseball|boxer|leader|activist|founder|family|house of|home of|statue of|memorial to)\b/.test(combined)) {
    return 'People';
  }
  if (/\b(19[0-9]{2}|1900s|century|skyscraper|railroad|station|capitol|courthouse|hotel|theater|theatre|stadium|airport|museum|university|college|school|library|bridge|dam|district)\b/.test(combined)) {
    return '1900s';
  }
  return 'History';
}

function cleanWikiExtract(extract = '') {
  return extract
    .replace(/\s+/g, ' ')
    .replace(/\([^)]*listen[^)]*\)/gi, '')
    .trim();
}

const SKIP_TITLE_RE = /^(list of|index of|template:|category:|disambiguation|high school|elementary school|middle school|zip code|area code|interstate \d|u\.s\. route \d|state route \d)/i;

/**
 * Fetch real geo-tagged Wikipedia stories around (lat, lon).
 * Combines geosearch with extracts, coordinates, URLs, and thumbnails in one CORS request.
 */
export async function fetchNearbyStories({ lat, lon, cityName = '', state = '', radiusMeters = 10000, limit = 16, signal }) {
  const safeRadius = Math.min(10000, Math.max(1000, Math.round(radiusMeters)));
  const cacheKey = `wiki:${lat.toFixed(3)},${lon.toFixed(3)}:${safeRadius}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'geosearch',
    ggscoord: `${lat}|${lon}`,
    ggsradius: String(safeRadius),
    ggslimit: String(Math.min(20, limit)),
    ggstypes: 'landmark|city|event|mountain|river|building',
    prop: 'coordinates|pageimages|extracts|info',
    inprop: 'url',
    colimit: '20',
    piprop: 'thumbnail',
    pithumbsize: '720',
    pilimit: '20',
    exintro: '1',
    explaintext: '1',
    exsentences: '5',
    exlimit: '20',
  });

  // Note: Wikipedia's geosearch doesn't always accept ggstypes; keep it safe without ggstypes
  params.delete('ggstypes');

  const url = `https://en.wikipedia.org/w/api.php?${params.toString()}`;
  const res = await fetchWithTimeout(url, { signal }, 10000);
  if (!res.ok) throw new Error('Could not load location-based stories right now.');
  const data = await res.json();
  const pages = Object.values(data.query?.pages || {});

  const stories = pages
    .filter((p) => {
      if (!p.title || SKIP_TITLE_RE.test(p.title)) return false;
      const extract = cleanWikiExtract(p.extract || '');
      if (extract.length < 95) return false;
      return true;
    })
    .map((p) => {
      const coord = p.coordinates?.[0];
      const sLat = coord?.lat ?? lat;
      const sLon = coord?.lon ?? lon;
      const distKm = haversineKm({ lat, lon }, { lat: sLat, lon: sLon });
      const text = cleanWikiExtract(p.extract);
      return {
        id: `wiki-${p.pageid}`,
        pageid: p.pageid,
        cityId: null,
        cityName: cityName || 'Nearby',
        state: state || '',
        lat: sLat,
        lon: sLon,
        distanceKm: distKm,
        cat: classifyStoryCategory(p.title, text),
        title: p.title,
        text,
        thumbnail: p.thumbnail?.source || null,
        url: p.fullurl || `https://en.wikipedia.org/?curid=${p.pageid}`,
        source: 'Wikipedia',
        isLive: true,
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);

  cache.set(cacheKey, stories);
  return stories;
}

/**
 * Fetch a nice representative Wikipedia thumbnail for a curated story title (optional enhancement).
 */
export async function fetchWikiThumbnail(query, signal) {
  const key = `thumb:${query}`;
  if (cache.has(key)) return cache.get(key);
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=1&prop=pageimages&piprop=thumbnail&pithumbsize=720`;
    const res = await fetchWithTimeout(url, { signal }, 6000);
    if (!res.ok) return null;
    const data = await res.json();
    const page = Object.values(data.query?.pages || {})[0];
    const thumb = page?.thumbnail?.source || null;
    cache.set(key, thumb);
    return thumb;
  } catch {
    return null;
  }
}

function buildAddress(tags = {}) {
  const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
  const city = tags['addr:city'] || tags['addr:town'] || '';
  const state = tags['addr:state'] || '';
  const postcode = tags['addr:postcode'] || '';
  const cityLine = [city, [state, postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [street, cityLine].filter(Boolean).join(', ');
}

function formatCuisine(raw = '') {
  if (!raw) return '';
  return raw
    .split(/[;,]/)
    .slice(0, 3)
    .map((s) => s.trim().replace(/_/g, ' '))
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' · ');
}

function classifyPlace(tags = {}) {
  const amenity = tags.amenity || '';
  const tourism = tags.tourism || '';
  if (tourism === 'hotel') return { group: 'hotel', label: 'Hotel' };
  if (tourism === 'motel') return { group: 'hotel', label: 'Motel' };
  if (tourism === 'inn' || tourism === 'bed_and_breakfast') return { group: 'hotel', label: 'Inn & B&B' };
  if (tourism === 'guest_house') return { group: 'hotel', label: 'Guest House' };
  if (tourism === 'hostel') return { group: 'hotel', label: 'Hostel' };
  if (tourism === 'resort') return { group: 'hotel', label: 'Resort' };
  if (amenity === 'cafe') return { group: 'restaurant', label: 'Cafe' };
  if (amenity === 'bakery') return { group: 'restaurant', label: 'Bakery' };
  if (amenity === 'pub' || amenity === 'bar') return { group: 'restaurant', label: 'Pub & Bar' };
  if (amenity === 'fast_food') return { group: 'restaurant', label: 'Quick Bite' };
  if (amenity === 'ice_cream') return { group: 'restaurant', label: 'Ice Cream' };
  if (amenity === 'diner') return { group: 'restaurant', label: 'Diner' };
  return { group: 'restaurant', label: 'Restaurant' };
}

function normalizeOverpassElement(el, anchor) {
  const tags = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (lat == null || lon == null || !tags.name) return null;
  const { group, label } = classifyPlace(tags);
  const website = tags.website || tags['contact:website'] || tags.url || '';
  const safeWebsite = website
    ? /^https?:\/\//i.test(website)
      ? website
      : `https://${website}`
    : '';
  const phone = tags.phone || tags['contact:phone'] || '';
  const badges = [];
  if (tags.outdoor_seating === 'yes') badges.push('Outdoor seating');
  if (tags.takeaway === 'yes') badges.push('Takeaway');
  if (tags.internet_access === 'wlan' || tags.internet_access === 'yes') badges.push('Wi-Fi');
  if (tags.wheelchair === 'yes') badges.push('Accessible');
  if (tags.breakfast === 'yes') badges.push('Breakfast');
  if (tags.stars) badges.push(`${tags.stars}★`);

  return {
    id: `osm-place-${el.type}-${el.id}`,
    name: tags.name,
    group,
    label,
    cuisine: formatCuisine(tags.cuisine),
    address: buildAddress(tags),
    hours: tags.opening_hours || '',
    phone,
    website: safeWebsite,
    stars: tags.stars || '',
    badges: badges.slice(0, 3),
    lat,
    lon,
    distanceKm: haversineKm(anchor, { lat, lon }),
    infoScore: (tags.website || tags['contact:website'] ? 2 : 0) + (tags.opening_hours ? 1 : 0) + (phone ? 1 : 0) + (tags['addr:street'] ? 1 : 0) + (tags.cuisine ? 1 : 0) + (tags.stars ? 2 : 0),
  };
}

/**
 * Query real nearby restaurants and/or hotels from OpenStreetMap Overpass API.
 * Includes mirror fallback and caching.
 */
export async function fetchNearbyPlaces({ lat, lon, type = 'all', radiusMeters = 5000, signal }) {
  const safeRadius = Math.min(25000, Math.max(500, Math.round(radiusMeters)));
  const cacheKey = `overpass:${type}:${lat.toFixed(3)},${lon.toFixed(3)}:${safeRadius}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const clauses = [];
  if (type === 'restaurant' || type === 'all') {
    clauses.push(`nwr["amenity"~"^(restaurant|cafe|diner|bakery|pub|fast_food)$"]["name"](around:${safeRadius},${lat},${lon});`);
  }
  if (type === 'hotel' || type === 'all') {
    clauses.push(`nwr["tourism"~"^(hotel|motel|inn|guest_house|bed_and_breakfast|hostel|resort)$"]["name"](around:${safeRadius},${lat},${lon});`);
  }

  const query = `[out:json][timeout:12];(${clauses.join('')});out center tags 70;`;

  const queryEndpoint = async (endpoint) => {
    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal,
      },
      10000
    );
    if (!res.ok) throw new Error(`Overpass returned HTTP ${res.status}`);
    const data = await res.json();
    const seen = new Set();
    return (data.elements || [])
      .map((el) => normalizeOverpassElement(el, { lat, lon }))
      .filter((p) => {
        if (!p) return false;
        const dedupe = `${p.group}:${p.name.toLowerCase()}`;
        if (seen.has(dedupe)) return false;
        seen.add(dedupe);
        return true;
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  };

  try {
    const places = await Promise.any(OVERPASS_ENDPOINTS.map(queryEndpoint));
    cache.set(cacheKey, places);
    return places;
  } catch (err) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new Error('Nearby place search is temporarily unavailable.');
  }
}
