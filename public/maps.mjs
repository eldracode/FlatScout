export function parseMapsUrl(value) {
  const invalid = 'Paste an HTTPS Google Maps link to a single place.';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(invalid);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error(invalid);

  const host = url.hostname;
  if ((host === 'maps.app.goo.gl' && /^\/[\w-]+\/?$/.test(url.pathname)) ||
      (host === 'goo.gl' && /^\/maps\/[\w-]+\/?$/.test(url.pathname))) {
    return {url: url.href, waypoint: null, short: true};
  }

  const googleHost = /^(?:(?:www|maps)\.)?google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(host);
  const mapsPath = /^\/maps(?:\/|$)/.test(url.pathname);
  if (!googleHost || (!mapsPath && !host.startsWith('maps.'))) throw new Error(invalid);
  if (/^\/maps\/(?:dir|embed)(?:\/|$)/.test(url.pathname)) throw new Error(invalid);

  const placeId = url.searchParams.get('query_place_id') ?? url.searchParams.get('place_id');
  const query = (url.searchParams.get('query') ?? url.searchParams.get('q') ?? '').trim();
  const placePath = url.pathname.startsWith('/maps/place/');
  const pin = placePath && (url.pathname.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ??
    url.pathname.match(/^\/maps\/place\/(-?\d+(?:\.\d+)?)(?:,|%2C)(?:\+|%20)*(-?\d+(?:\.\d+)?)(?:\/|$)/i));
  let waypoint = null;
  if (placeId && /^[\w-]+$/.test(placeId)) waypoint = 'places/' + placeId;
  else if (pin) waypoint = pin[1] + ', ' + pin[2];
  else if (query) waypoint = query;
  if (waypoint?.length > 300 || (!waypoint && !placePath && !url.searchParams.has('cid'))) {
    throw new Error(invalid);
  }
  return {url: url.href, waypoint};
}

async function post(path, body, signal) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The request could not be completed.');
  return data;
}

export async function resolveMapsUrl(link, signal) {
  if (link.waypoint !== null) return link.waypoint;
  try {
    const result = await post('/api/resolve', {url: link.url}, signal);
    return result.place;
  } catch (error) {
    throw new Error(error.message + ' You can also open the share link and copy the full Google Maps URL.');
  }
}

export async function calculateRoutes(origin, places) {
  const start = /^https?:\/\//i.test(origin) ? await resolveMapsUrl(parseMapsUrl(origin)) : origin;
  const results = [];
  for (let offset = 0; offset < places.length; offset += 49) {
    const batch = places.slice(offset, offset + 49);
    const estimates = await post('/api/routes', {
      origin: start,
      destinations: batch.map(place => place.address),
    });
    results.push(...batch.map((place, index) => ({
      place,
      meters: estimates[index].meters,
      googleMinutes: estimates[index].minutes,
      issue: estimates[index].issue,
    })));
  }
  return results;
}
