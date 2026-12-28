import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const TILE_LAYERS = {
  voyager: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    maxZoom: 19,
    className: 'tg-tiles-warm',
  },
  light: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
    maxZoom: 16,
    className: 'tg-tiles-light',
  },
  osm: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; OpenStreetMap contributors',
    maxZoom: 19,
    className: 'tg-tiles-osm',
  },
};

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class TourMap {
  constructor(container, options = {}) {
    this.container = container;
    this.onStopClick = options.onStopClick;
    this.onStoryClick = options.onStoryClick;
    this.onPlaceClick = options.onPlaceClick;
    this.currentStyle = options.style || 'voyager';

    this.map = L.map(container, {
      center: [36.8, -88.0],
      zoom: 5,
      zoomControl: false,
      attributionControl: false,
      scrollWheelZoom: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(this.map);
    L.control.attribution({ position: 'bottomright', prefix: false }).addTo(this.map);

    this.tileLayer = null;
    this.setStyle(this.currentStyle);

    this.routeGroup = L.layerGroup().addTo(this.map);
    this.stopsGroup = L.layerGroup().addTo(this.map);
    this.storiesGroup = L.layerGroup().addTo(this.map);
    this.placesGroup = L.layerGroup().addTo(this.map);
    this.userGroup = L.layerGroup().addTo(this.map);

    this.resizeObserver = new ResizeObserver(() => {
      this.map.invalidateSize({ animate: false });
    });
    this.resizeObserver.observe(container);
  }

  setStyle(styleKey) {
    const key = TILE_LAYERS[styleKey] ? styleKey : 'voyager';
    this.currentStyle = key;
    const cfg = TILE_LAYERS[key];
    if (this.tileLayer) {
      this.map.removeLayer(this.tileLayer);
    }
    this.tileLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      className: cfg.className,
    }).addTo(this.map);
    this.tileLayer.bringToBack();
  }

  invalidate() {
    this.map.invalidateSize({ animate: false });
  }

  renderRoute(coordinatesLonLat, fallbackStops = []) {
    this.routeGroup.clearLayers();
    let latLngs = [];
    if (Array.isArray(coordinatesLonLat) && coordinatesLonLat.length > 1) {
      latLngs = coordinatesLonLat.map(([lon, lat]) => [lat, lon]);
    } else if (fallbackStops.length > 1) {
      latLngs = fallbackStops.map((s) => [s.lat, s.lon]);
    }
    if (latLngs.length < 2) return;

    // Cream halo line echoing the original prototype route
    L.polyline(latLngs, {
      color: '#fbfcf6',
      weight: 10,
      opacity: 0.9,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(this.routeGroup);

    // Forest dashed route stroke
    L.polyline(latLngs, {
      color: '#4e7354',
      weight: 3.5,
      opacity: 0.95,
      dashArray: '6 8',
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(this.routeGroup);
  }

  renderStops(stops = [], activeStopId = null, inRouteCheck = () => true) {
    this.stopsGroup.clearLayers();
    stops.forEach((stop, idx) => {
      const inTrip = inRouteCheck(stop, idx);
      const isActive = stop.id === activeStopId;
      const icon = L.divIcon({
        className: 'tg-stop-pin-wrap',
        html: `
          <div class="tg-stop-pin ${isActive ? 'is-active' : ''} ${inTrip ? '' : 'is-dim'}">
            <span class="tg-stop-dot"></span>
            <span class="tg-stop-label">${escapeHtml(stop.name)}</span>
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const marker = L.marker([stop.lat, stop.lon], {
        icon,
        zIndexOffset: isActive ? 900 : inTrip ? 400 : 100,
      });

      marker.on('click', () => this.onStopClick?.(stop, idx));
      marker.bindTooltip(`${escapeHtml(stop.name)}${stop.state ? `, ${escapeHtml(stop.state)}` : ''}`, {
        direction: 'top',
        offset: [0, -14],
        className: 'tg-tooltip',
      });
      marker.addTo(this.stopsGroup);
    });
  }

  renderLiveStories(stories = [], activeStoryId = null) {
    this.storiesGroup.clearLayers();
    stories.forEach((story) => {
      if (story.lat == null || story.lon == null) return;
      const isActive = story.id === activeStoryId;
      const icon = L.divIcon({
        className: 'tg-story-pin-wrap',
        html: `<div class="tg-story-pin ${isActive ? 'is-active' : ''}" title="${escapeHtml(story.title)}">✦</div>`,
        iconSize: [isActive ? 28 : 22, isActive ? 28 : 22],
        iconAnchor: [isActive ? 14 : 11, isActive ? 14 : 11],
      });

      const marker = L.marker([story.lat, story.lon], {
        icon,
        zIndexOffset: isActive ? 1000 : 300,
      });
      marker.on('click', () => this.onStoryClick?.(story));
      marker.bindTooltip(`<b>${escapeHtml(story.title)}</b><br><span style="opacity:.75">${escapeHtml(story.cat)}</span>`, {
        direction: 'top',
        offset: [0, -12],
        className: 'tg-tooltip',
      });
      marker.addTo(this.storiesGroup);
    });
  }

  renderPlaces(places = [], activePlaceId = null) {
    this.placesGroup.clearLayers();
    places.forEach((place) => {
      const isActive = place.id === activePlaceId;
      const isHotel = place.group === 'hotel';
      const glyph = isHotel
        ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 18v-8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8"/><path d="M3 14h18"/><path d="M7 11h3"/></svg>'
        : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M7 3v7a2 2 0 0 0 4 0V3"/><path d="M9 12v9"/><path d="M17 3v18"/><path d="M17 3c2 2 2 6 0 8"/></svg>';

      const icon = L.divIcon({
        className: 'tg-place-pin-wrap',
        html: `<div class="tg-place-pin ${isHotel ? 'is-hotel' : 'is-food'} ${isActive ? 'is-active' : ''}">${glyph}</div>`,
        iconSize: [isActive ? 30 : 24, isActive ? 30 : 24],
        iconAnchor: [isActive ? 15 : 12, isActive ? 15 : 12],
      });

      const marker = L.marker([place.lat, place.lon], {
        icon,
        zIndexOffset: isActive ? 950 : 250,
      });

      const sub = [place.label, place.cuisine].filter(Boolean).join(' · ');
      marker.bindPopup(
        `<div class="tg-popup">
          <div class="tg-popup-tag">${escapeHtml(sub)}</div>
          <div class="tg-popup-title">${escapeHtml(place.name)}</div>
          ${place.address ? `<div class="tg-popup-meta">${escapeHtml(place.address)}</div>` : ''}
          ${place.hours ? `<div class="tg-popup-meta">Hours: ${escapeHtml(place.hours)}</div>` : ''}
          ${place.website ? `<a class="tg-popup-link" href="${escapeHtml(place.website)}" target="_blank" rel="noopener">Website ↗</a>` : ''}
        </div>`,
        { closeButton: false, maxWidth: 240, className: 'tg-leaflet-popup' }
      );

      marker.on('click', () => this.onPlaceClick?.(place));
      marker.addTo(this.placesGroup);
    });
  }

  renderUserLocation(pos) {
    this.userGroup.clearLayers();
    if (!pos) return;
    if (pos.accuracy && pos.accuracy < 5000) {
      L.circle([pos.lat, pos.lon], {
        radius: pos.accuracy,
        color: '#254c40',
        weight: 1,
        fillColor: '#d9ec9e',
        fillOpacity: 0.2,
      }).addTo(this.userGroup);
    }
    const icon = L.divIcon({
      className: 'tg-user-pin-wrap',
      html: '<div class="tg-user-pin"><span class="tg-user-pulse"></span><span class="tg-user-core"></span></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    L.marker([pos.lat, pos.lon], { icon, zIndexOffset: 1100 })
      .bindTooltip('Your location', { direction: 'top', offset: [0, -10], className: 'tg-tooltip' })
      .addTo(this.userGroup);
  }

  fitPoints(points = [], padding = [44, 44], maxZoom = 13) {
    const valid = points.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon));
    if (!valid.length) return;
    if (valid.length === 1) {
      this.map.flyTo([valid[0].lat, valid[0].lon], Math.min(maxZoom, 13), { duration: 0.7 });
      return;
    }
    const bounds = L.latLngBounds(valid.map((p) => [p.lat, p.lon]));
    this.map.fitBounds(bounds, { padding, maxZoom, animate: true, duration: 0.6 });
  }

  focusPoint(lat, lon, zoom = 14) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    this.map.flyTo([lat, lon], zoom, { duration: 0.65 });
  }

  destroy() {
    this.resizeObserver?.disconnect();
    this.map.remove();
  }
}
