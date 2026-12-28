# Tour Guide — Every town has a story

A road-trip companion web app built with **Vite**, **Vanilla HTML/CSS/JavaScript**, and **Leaflet**. It preserves a warm editorial aesthetic while adding live interactive maps, location-based Wikipedia stories, real driving routes, and OpenStreetMap restaurant and hotel search.

## Features

- **Live interactive map** (Leaflet) with three keyless basemap styles (`Map: Warm`, `Map: Light`, and `Map: Topo`), clickable stop pins, live story pins, dining/hotel pins, popups, fit-route control, and live GPS location tracking.
- **Real driving routes** powered by [OSRM](https://project-osrm.org/) with road geometry, distance (`mi`/`km`), and estimated drive time.
- **Curated road trip included**: Explore the built-in `Dallas → Pittsburgh` route (6 stops, 12 curated stories with verified sources) immediately—even offline.
- **Location-based stories**: Fetches real geo-tagged stories from the **Wikipedia Geosearch API** around any stop, searched town, or GPS position—complete with extracts, thumbnails, distance away, category filters, and source links.
- **Custom trip planner**: Search any start and finish city (powered by Photon / Nominatim geocoding) inside `Edit trip ↗` to map a custom route and automatically sample intermediate stops.
- **Restaurant & hotel search**: Dedicated **Dining & Stays** view backed by the **OpenStreetMap Overpass API** with parallel mirror fallback, radius selector, sorting, keyword/cuisine filtering, synchronized map pins, hours/address/phone/website details, and Google Maps directions links.
- **Audio narration & Driving Mode**: Web Speech API playback with speed control (`0.85×`–`1.75×`), voice selection, progress bar, animated waveform, optional GPS auto-play, and a distraction-free fullscreen Driving Mode overlay.
- **Local persistence**: Saves curated stories, live Wikipedia stories, bookmarked restaurants/hotels, and preferences (`mi`/`km`, map style, speed, voice, search radius) in `localStorage`.

## Run locally

Requires [Node.js](https://nodejs.org/) (v18+ recommended).

```bash
npm install
npm run dev
```

Open the local URL printed by Vite in your browser.

## Build for production

```bash
npm run build
npm run preview
```

The static production bundle is generated in `dist/`.
