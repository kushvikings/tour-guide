export function haversineKm(a, b) {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLon = (b.lon - a.lon) * r;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function kmToMiles(km) {
  return km * 0.621371;
}

export function formatDistance(km, unit = 'mi') {
  if (km == null || Number.isNaN(km)) return '';
  if (unit === 'km') {
    if (km < 1) return `${Math.round(km * 1000)} m`;
    if (km < 10) return `${km.toFixed(1)} km`;
    return `${Math.round(km).toLocaleString()} km`;
  }
  const mi = kmToMiles(km);
  if (mi < 0.2) return `${Math.round(km * 3280.84)} ft`;
  if (mi < 10) return `${mi.toFixed(1)} mi`;
  return `${Math.round(mi).toLocaleString()} mi`;
}

export function formatDuration(seconds) {
  if (!seconds || Number.isNaN(seconds)) return '';
  const totalMins = Math.round(seconds / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours === 0) return `${mins}m`;
  return `${hours}h ${mins}m`;
}

/**
 * Sample evenly spaced interior points along a GeoJSON LineString coordinates array ([lon, lat]).
 */
export function sampleRouteWaypoints(coords, maxIntermediate = 4) {
  if (!Array.isArray(coords) || coords.length < 3 || maxIntermediate <= 0) {
    return [];
  }
  const dists = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineKm(
      { lat: coords[i - 1][1], lon: coords[i - 1][0] },
      { lat: coords[i][1], lon: coords[i][0] }
    );
    dists.push(total);
  }
  if (total < 40) return [];
  const count = Math.min(maxIntermediate, Math.max(1, Math.floor(total / 140)));
  const targets = [];
  for (let k = 1; k <= count; k++) {
    const targetDist = (total * k) / (count + 1);
    let idx = dists.findIndex((d) => d >= targetDist);
    if (idx < 0) idx = coords.length - 2;
    targets.push({ lat: coords[idx][1], lon: coords[idx][0], ratio: k / (count + 1) });
  }
  return targets;
}

export function estimateReadSeconds(title = '', text = '') {
  const words = `${title} ${text}`.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(15, Math.ceil(words / 2.4));
}

export function googleMapsSearchUrl(query, lat, lon) {
  if (lat != null && lon != null) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}&center=${lat},${lon}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function googleMapsDirectionsUrl(lat, lon, label = '') {
  const dest = label ? `${lat},${lon}` : `${lat},${lon}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}
