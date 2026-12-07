import {createServer} from 'node:http';
import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {constants as fsFlags, fsyncSync, fstatSync, openSync, readFileSync, writeFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {parseMapsUrl} from './public/maps.mjs';
import {GoogleApiError, resolvePlace, routeMatrix, waypoint} from './server-maps.mjs';

const key = process.env.MAPS_API_KEY?.trim();
const codes = (process.env.INVITE_CODES ?? '').split(',').map(code => code.trim()).filter(Boolean);
if (!key || !codes.length || codes.some(code => code.length > 200)) {
  console.error('Set MAPS_API_KEY and INVITE_CODES in your environment. Each invite code must be 1–200 characters.');
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8765);
const host = process.env.HOST ?? '127.0.0.1';
const configuredOrigin = process.env.APP_ORIGIN?.trim() || undefined;
const loopbackNames = ['127.0.0.1', 'localhost', '[::1]'];
const origin = new URL(configuredOrigin ?? ('http://127.0.0.1:' + port));
if (origin.protocol !== 'https:' &&
    (origin.protocol !== 'http:' || !loopbackNames.includes(origin.hostname))) {
  throw new Error('Use an HTTPS APP_ORIGIN when serving Flat Scout remotely.');
}
const loopbackOrigins = configuredOrigin ? [] : loopbackNames.map(name => new URL('http://' + name + ':' + port));
const secure = origin.protocol === 'https:';
const cookieName = secure ? '__Host-flat-scout-invite' : 'flat-scout-invite';
const sessionAge = 365 * 24 * 60 * 60;
const signature = value => createHmac('sha256', key).update(value).digest('hex');
const uniqueCodes = [...new Set(codes)].sort();
const scope = signature(JSON.stringify(uniqueCodes));
const codeHashes = uniqueCodes.map(code => signature('invite:' + code));
const legacySessionSignature = session => signature('session:' + origin.origin + ':' + scope + ':' + session);
const sessionSignature = session => signature('session-v2:' + origin.origin + ':' + session);
const sameHash = (left, right) => timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
const invite = await readFile(new URL('./invite.html', import.meta.url), 'utf8');
const configuredRedeemedPath = process.env.REDEEMED_INVITES_FILE;
const redeemedPath = configuredRedeemedPath || new URL('./redeemed-invites.txt', import.meta.url);
const redeemedOpenFlags = fsFlags.O_RDWR | fsFlags.O_APPEND | (configuredRedeemedPath ? 0 : fsFlags.O_CREAT);
let redeemedFile;
try {
  redeemedFile = openSync(redeemedPath, redeemedOpenFlags, 0o600);
} catch (error) {
  throw new Error('Cannot open the invite redemption file for writing at ' + redeemedPath +
    '. Check that the host file is mounted and writable (' + error.code + ').', {cause: error});
}
if (!fstatSync(redeemedFile).isFile()) throw new Error('The redeemed invites path must be a regular file.');
const redeemedText = readFileSync(redeemedFile, 'utf8');
if (!/^(?:[0-9a-f]{64}\n)*$/.test(redeemedText)) {
  throw new Error('The redeemed invites file is invalid. Restore it from a backup before starting Flat Scout.');
}
const redeemedCodes = new Set(redeemedText.split('\n').filter(Boolean));
let redemptionWriteFailed = false;

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/maps.mjs', ['maps.mjs', 'text/javascript; charset=utf-8']],
  ['/storage.mjs', ['storage.mjs', 'text/javascript; charset=utf-8']],
]);

function hasSession(request) {
  const cookies = (request.headers.cookie ?? '').split(';').map(cookie => cookie.trim());
  const cookie = cookies.find(entry => entry.startsWith(cookieName + '='));
  const token = cookie?.slice(cookieName.length + 1);
  const parts = token?.match(/^((\d{1,12})\.[a-f0-9]{32})\.([a-f0-9]{64})$/);
  return Boolean(parts && Number(parts[2]) > Date.now() / 1000 &&
    (sameHash(parts[3], sessionSignature(parts[1])) || sameHash(parts[3], legacySessionSignature(parts[1]))));
}

function redirect(response, location) {
  response.writeHead(303, {Location: location}).end();
}

function isSameOriginPost(request) {
  const requestOrigin = loopbackOrigins.find(url => url.host === request.headers.host) ?? origin;
  const submittedOrigin = request.headers.origin;
  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin') return false;
  if (submittedOrigin && submittedOrigin !== 'null') return submittedOrigin === requestOrigin.origin;
  return fetchSite === 'same-origin' && request.headers.host === requestOrigin.host;
}

function setSession(response) {
  const expires = Math.floor(Date.now() / 1000) + sessionAge;
  const session = expires + '.' + randomBytes(16).toString('hex');
  const token = session + '.' + sessionSignature(session);
  const flags = '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + sessionAge +
    '; Expires=' + new Date(expires * 1000).toUTCString() + (secure ? '; Secure' : '');
  response.setHeader('Set-Cookie', cookieName + '=' + token + flags);
}

function showInvite(response, status = 200, error = '') {
  response.writeHead(status, {'Content-Type': 'text/html; charset=utf-8'});
  response.end(invite.replace('<!-- error -->', error ? '<p class="notice warning" role="alert">' + error + '</p>' : ''));
}

function json(response, status, data) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
  response.end(JSON.stringify(data));
}

async function readBody(request, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    length += chunk.length;
    if (length > limit) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const windowMs = 10 * 60 * 1000;
const attempts = new Map();
const cleanup = setInterval(() => {
  for (const [ip, attempt] of attempts) {
    if (attempt.until <= Date.now()) attempts.delete(ip);
  }
}, windowMs);
cleanup.unref();

async function unlock(request, response) {
  const ip = request.socket.remoteAddress;
  const existing = attempts.get(ip);
  const now = Date.now();
  const attempt = existing?.until > now ? existing : {until: now + windowMs, count: 0};
  if (attempt.count >= 10) {
    response.setHeader('Retry-After', Math.ceil((attempt.until - now) / 1000));
    return showInvite(response, 429, 'Too many attempts. Try again in a few minutes.');
  }
  attempt.count += 1;
  attempts.set(ip, attempt);
  const body = await readBody(request, 4096);
  const submitted = new URLSearchParams(body ?? '').get('code')?.trim();
  const candidate = signature('invite:' + (submitted ?? ''));
  let matches = 0;
  for (const hash of codeHashes) matches |= Number(sameHash(candidate, hash));
  if (!matches) return showInvite(response, 401, 'That invite code is incorrect.');

  const digest = createHash('sha256').update(submitted).digest('hex');
  if (redeemedCodes.has(digest)) return showInvite(response, 409, 'This invite code has already been used.');
  if (redemptionWriteFailed) {
    return showInvite(response, 503, 'Invite redemption storage is unavailable. Contact the site owner.');
  }
  // Keep the check, durable write, and in-memory update synchronous in this server process.
  try {
    writeFileSync(redeemedFile, digest + '\n');
    fsyncSync(redeemedFile);
    redeemedCodes.add(digest);
  } catch (error) {
    redemptionWriteFailed = true;
    console.error('Could not persist an invite redemption:', error.code ?? error.name);
    return showInvite(response, 503, 'Invite redemption storage is unavailable. Contact the site owner.');
  }
  attempts.delete(ip);
  setSession(response);
  redirect(response, '/');
}

async function mapsEndpoint(path, request, response) {
  const raw = await readBody(request, 65536);
  let body;
  try {
    body = JSON.parse(raw ?? '');
  } catch {
    return json(response, 400, {error: 'Invalid request.'});
  }
  if (path === '/api/resolve') {
    let link;
    try {
      if (typeof body?.url !== 'string' || body.url.length > 4096) throw new Error();
      link = parseMapsUrl(body.url);
    } catch {
      return json(response, 400, {error: 'Paste an HTTPS Google Maps link to a single place.'});
    }
    try {
      const place = await resolvePlace(key, link);
      if (place) return json(response, 200, {place});
    } catch (error) {
      const status = error instanceof GoogleApiError ? error.status : null;
      if (status === 401 || status === 403) {
        return json(response, 502, {
          error: 'Google denied access to the Maps link resolver. Enable Maps Experience agent tools in Google Cloud and allow it in the server key’s API restrictions.',
        });
      }
      if (status === 429) {
        return json(response, 503, {error: 'Google’s link resolver is rate-limited. Try again in a few minutes.'});
      }
      if (status !== 400 && status !== 404) {
        return json(response, 502, {error: 'Google’s link resolver is temporarily unavailable.'});
      }
    }
    return json(response, 422, {error: 'Google Maps could not find a single place at that link.'});
  }

  const originWaypoint = waypoint(body?.origin);
  const addresses = body?.destinations;
  if (!originWaypoint || !Array.isArray(addresses) || addresses.length === 0 || addresses.length > 49) {
    return json(response, 400, {error: 'Check the flat location and frequent places.'});
  }
  const destinations = addresses.map(waypoint);
  if (destinations.includes(null)) return json(response, 400, {error: 'Check the destination addresses or coordinates.'});
  try {
    return json(response, 200, await routeMatrix(key, originWaypoint, destinations));
  } catch (error) {
    if (error instanceof GoogleApiError) {
      console.warn('Google Routes request failed: HTTP ' + error.status);
      if (error.status === 401 || error.status === 403) {
        return json(response, 502, {error: 'Google denied the Routes API request. Check that the server key is allowed to use Routes API.'});
      }
      if (error.status === 429) {
        return json(response, 503, {error: 'Google Routes is rate-limited. Try again in a few minutes.'});
      }
    } else {
      const failure = error.name === 'TimeoutError' ? 'timeout'
        : error instanceof SyntaxError ? 'invalid JSON' : 'connection error or invalid response';
      console.warn('Google Routes request failed: ' + failure);
    }
    return json(response, 502, {error: 'Google Routes could not complete the request. Check the flat location or try again.'});
  }
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  try {
    const path = new URL(request.url, origin).pathname;
    const signedIn = hasSession(request);
    if (request.method === 'POST' && !isSameOriginPost(request)) {
      const message = 'Open Flat Scout at its configured address and try again.';
      if (path === '/unlock') return showInvite(response, 403, message);
      return json(response, 403, {error: message});
    }
    if (path === '/unlock' && request.method === 'POST') {
      if (signedIn) return redirect(response, '/');
      return await unlock(request, response);
    }
    if (path === '/invite' && request.method === 'GET') {
      return signedIn ? redirect(response, '/') : showInvite(response);
    }
    if (path.startsWith('/api/')) {
      if (!signedIn) return json(response, 401, {error: 'Unlock Flat Scout to continue.'});
      if (request.method === 'POST' && ['/api/resolve', '/api/routes'].includes(path)) {
        return await mapsEndpoint(path, request, response);
      }
    }
    const asset = assets.get(path);
    if (asset && request.method === 'GET') {
      if (!signedIn && path !== '/styles.css') {
        if (path === '/' || path === '/index.html') return redirect(response, '/invite');
        return json(response, 401, {error: 'Invite code required.'});
      }
      const [file, type] = asset;
      if (file === 'index.html') setSession(response);
      const content = await readFile(new URL('./public/' + file, import.meta.url));
      response.writeHead(200, {'Content-Type': type}).end(content);
      return;
    }
    json(response, 404, {error: 'Page unavailable.'});
  } catch {
    json(response, 502, {error: 'The request could not be completed. Check the location and Google API configuration.'});
  }
});

server.listen(port, host, () => {
  console.log('Flat Scout is ready at ' + origin.origin);
  console.log('Invite redemption file: ' + redeemedPath + ' (' + redeemedCodes.size + ' recorded)');
});
