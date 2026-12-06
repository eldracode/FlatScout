import {parseMapsUrl} from './public/maps.mjs';

export function waypoint(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) return null;
  if (/^places\/[\w-]+$/.test(value)) return {placeId: value.slice(7)};
  const coords = value.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!coords) return {address: value};
  const latitude = Number(coords[1]);
  const longitude = Number(coords[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return {location: {latLng: {latitude, longitude}}};
}

async function googlePost(key, url, body, fields) {
  const headers = {'Content-Type': 'application/json', 'X-Goog-Api-Key': key};
  if (fields) headers['X-Goog-FieldMask'] = fields;
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new GoogleApiError(response.status);
  }
  return response.json();
}

export class GoogleApiError extends Error {
  constructor(status) {
    super('Google Maps API request failed');
    this.status = status;
  }
}

export async function routeMatrix(key, origin, destinations) {
  const rows = await googlePost(key, 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
    origins: [{waypoint: origin}],
    destinations: destinations.map(destination => ({waypoint: destination})),
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
  }, 'destinationIndex,status,condition,distanceMeters,duration');

  const unavailable = {meters: null, minutes: null};
  const results = Array.from(destinations, () => unavailable);
  for (const row of rows) {
    if (row.condition !== 'ROUTE_EXISTS' || row.status?.code) continue;
    const index = row.destinationIndex ?? 0;
    if (!Number.isInteger(index) || index < 0 || index >= results.length) continue;
    const duration = typeof row.duration === 'string' && /^\d+(?:\.\d+)?s$/.test(row.duration)
      ? Number(row.duration.slice(0, -1)) : null;
    results[index] = {
      meters: Number.isFinite(row.distanceMeters) ? row.distanceMeters : 0,
      minutes: duration === null ? null : Math.round(duration / 60),
    };
  }
  return results;
}

async function readShortDestination(url) {
  try {
    // Only request the validated Google short link. Read the redirect without following it.
    const response = await fetch(url, {redirect: 'manual', signal: AbortSignal.timeout(5000)});
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || response.status < 300 || response.status >= 400) return null;
    return parseMapsUrl(new URL(location, url).href).waypoint;
  } catch {
    return null;
  }
}

export async function resolvePlace(key, link) {
  if (link.waypoint !== null) return link.waypoint;
  if (link.short) {
    const destination = await readShortDestination(link.url);
    if (destination && waypoint(destination)) return destination;
  }
  const result = await googlePost(key, 'https://mapstools.googleapis.com/v1:resolveMapsUrls', {urls: [link.url]});
  const place = result.entities?.[0]?.place;
  return typeof place === 'string' && /^places\/[\w-]{1,293}$/.test(place) ? place : null;
}
