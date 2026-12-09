# WAYLO

**Find your way. Even offline.**

An independent map and navigation project by **Ankit Das**.

## Development

Requirements: Node.js 20+ and npm.

```bash
npm install
npm run dev
```

Build and checks:

```bash
npm run check
npm run lint
npm run test
npm run build
```

## Current capabilities

- Interactive MapLibre map using OpenStreetMap raster tiles.
- Online place search through Nominatim.
- Driving route calculation through the public OSRM demo service.
- Browser geolocation, saved places and recent searches.
- Responsive mobile-first PWA shell and local app-shell caching.

## Important limitations

Full offline maps and offline route calculation are not yet implemented. The app shell and saved place lists are stored locally, but map tiles, geocoding and routing currently require a network connection. Offline regional maps require a legally sourced map package and a compatible offline routing dataset/engine. Walking routing is not configured in this build.

OpenStreetMap data is provided under the Open Database License. Map tile usage is subject to the tile provider's usage policy. The public Nominatim and OSRM demo endpoints are community services and are not production SLAs.

## Credits

Created by **Ankit Das**.
