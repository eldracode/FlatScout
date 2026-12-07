import {dataKey, loadData, mergeData, parseData, updateData} from './storage.mjs';
import {calculateRoutes, parseMapsUrl, resolveMapsUrl} from './maps.mjs';

const byId = id => document.getElementById(id);
const origin = byId('origin');
const nameInput = byId('flat-name');
const placeDialog = byId('place-dialog');
const placeName = byId('place-name');
const placeUrl = byId('place-url');
const placeHours = byId('place-hours');
const placeMinutes = byId('place-minutes');
const savePlace = byId('save-place');
const settingsDialog = byId('settings-dialog');
const calculate = byId('calculate');
const locate = byId('locate');
const locationStatus = byId('location-status');
const status = byId('status');
const backupFile = byId('backup-file');
const storageError = byId('storage-error');
let data = {version: 1, places: [], flats: []};
let selectedFlat = null;
let editingPlace = null;
let placeRequest;
let requestId = 0;
let locationRequestId = 0;
let notification;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function button(text, handler, label = text) {
  const node = element('button', text, 'text-button');
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.addEventListener('click', handler);
  return node;
}

function notify(message) {
  clearTimeout(notification);
  status.textContent = message;
  status.hidden = false;
  notification = setTimeout(() => { status.hidden = true; }, 6000);
}

function modalError(dialog, message) {
  let warning = dialog.querySelector('[role="alert"]');
  if (!warning) {
    warning = element('p', '', 'notice warning');
    warning.setAttribute('role', 'alert');
    dialog.firstElementChild.append(warning);
  }
  warning.textContent = message;
  warning.hidden = !message;
}

function persist(update, onError = notify) {
  try {
    data = updateData(localStorage, update);
    storageError.hidden = true;
  } catch {
    onError('Changes could not be saved. Check whether browser storage is available or full.');
    return false;
  }
  render();
  navigator.storage?.persist?.().catch(() => {});
  return true;
}

function refresh() {
  try {
    data = loadData(localStorage);
    storageError.hidden = true;
  } catch {
    storageError.textContent = 'Saved data could not be read. Check this browser’s storage settings.';
    storageError.hidden = false;
  }
  render();
}

function listing(id, records, populate) {
  const list = byId(id);
  list.replaceChildren(...records.map(record => {
    const item = element('li');
    populate(item, record);
    return item;
  }));
  byId(id + '-empty').hidden = records.length > 0;
}

function row(item, title, subtitle, ...buttons) {
  const label = element('div', undefined, 'row-label');
  label.append(element('strong', title), element('p', subtitle, 'muted'));
  const actions = element('div', undefined, 'row-actions');
  actions.append(...buttons);
  item.append(label, actions);
}

function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return remainder + ' min';
  return hours + ' hr' + (remainder ? ' ' + remainder + ' min' : '');
}

function commutePlaces() {
  return data.places.length ? data.places : selectedFlat?.places ?? [];
}

function render() {
  listing('places', data.places, (item, place) => {
    const location = place.mapsUrl ? 'Google Maps place' : place.address;
    const subtitle = place.minutes === null ? location : location + ' · ' + formatDuration(place.minutes) + ' usual';
    row(item, place.name, subtitle,
      button('Edit', () => openPlace(place), 'Edit ' + place.name),
      button('Remove', () => removeRecord('places', place), 'Remove ' + place.name));
  });
  listing('flats', data.flats, (item, flat) => {
    const count = flat.places.length;
    row(item, flat.name, count + (count === 1 ? ' place · ' : ' places · ') + new Date(flat.savedAt).toLocaleDateString(),
      button('Open', () => openFlat(flat), 'Open ' + flat.name),
      button('Remove', () => removeRecord('flats', flat), 'Remove ' + flat.name));
  });
  byId('flat-note').textContent = selectedFlat && !data.places.length
    ? 'Using this flat’s saved places.'
    : 'Driving estimates use current traffic for your frequent places.';
  byId('save').textContent = selectedFlat ? 'Update saved flat' : 'Save flat';

  let reset = byId('reset-flat');
  if (selectedFlat && !reset) {
    reset = button('Check a different flat', resetFlat);
    reset.id = 'reset-flat';
    byId('flat-form').append(reset);
  }
  if (reset) reset.hidden = !selectedFlat;
}

function clearResults() {
  requestId += 1;
  byId('results-card').hidden = true;
  calculate.textContent = 'Calculate commutes';
  calculate.disabled = false;
}

function resetFlat() {
  selectedFlat = null;
  nameInput.value = '';
  origin.value = '';
  clearLocationStatus();
  clearResults();
  render();
  origin.focus();
}

function openFlat(flat) {
  selectedFlat = flat;
  nameInput.value = flat.name;
  origin.value = flat.origin;
  clearLocationStatus();
  clearResults();
  render();
  nameInput.focus();
  notify('Flat opened. Calculate commutes for fresh estimates.');
}

function removeRecord(collection, record) {
  if (!window.confirm('Remove “' + record.name + '”?')) return;
  if (!persist(current => ({
    ...current,
    [collection]: current[collection].filter(entry => entry.id !== record.id),
  }))) return;
  if (collection === 'flats' && selectedFlat?.id === record.id) resetFlat();
  if (collection === 'places') clearResults();
  notify('Removed ' + record.name + '.');
}

function openPlace(place) {
  placeRequest?.abort();
  placeRequest = undefined;
  setPlaceBusy(false);
  editingPlace = place;
  byId('place-title').textContent = place ? 'Edit place' : 'Add a place';
  placeName.value = place?.name ?? '';
  placeUrl.value = place?.mapsUrl ?? '';
  const legacyPlace = place && !place.mapsUrl;
  placeUrl.required = !legacyPlace;
  byId('place-url-help').textContent = legacyPlace
    ? 'Leave blank to keep the saved address, or paste a Maps link to replace it.'
    : 'Copy a link to a single place from Google Maps.';
  const duration = place?.minutes;
  placeHours.value = duration == null ? '' : String(Math.floor(duration / 60));
  placeMinutes.value = duration == null ? '' : String(duration % 60);
  modalError(placeDialog, '');
  placeDialog.showModal();
}

for (const [select, max] of [[placeHours, 168], [placeMinutes, 59]]) {
  for (let value = 0; value <= max; value += 1) {
    select.add(new Option(String(value), String(value)));
  }
}

function setPlaceBusy(busy) {
  for (const control of [placeName, placeUrl, placeHours, placeMinutes, savePlace]) {
    control.disabled = busy;
  }
  savePlace.textContent = busy ? 'Resolving link…' : 'Save place';
}

placeDialog.addEventListener('close', () => {
  if (!placeDialog.open) placeRequest?.abort();
});

byId('place-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (placeRequest) return;
  const name = placeName.value.trim();
  const url = placeUrl.value.trim();
  const hours = placeHours.value;
  const mins = placeMinutes.value;
  const minutes = hours === '' && mins === '' ? null : Number(hours) * 60 + Number(mins);
  const showError = message => modalError(placeDialog, message);
  if (!name || (!url && !editingPlace?.address)) return showError('Enter a name and a Google Maps URL.');
  if (minutes > 10080) return showError('Choose a usual travel time of up to seven days.');

  let address = editingPlace?.address;
  let mapsUrl = editingPlace?.mapsUrl;
  if (url && url !== mapsUrl) {
    const request = new AbortController();
    placeRequest = request;
    try {
      const link = parseMapsUrl(url);
      if (link.url.length > 4096) throw new Error('Choose a shorter Maps link for this place.');
      if (link.waypoint === null) setPlaceBusy(true);
      address = await resolveMapsUrl(link, request.signal);
      if (!placeDialog.open || request.signal.aborted || placeRequest !== request) return;
      mapsUrl = link.url;
    } catch (error) {
      if (placeDialog.open && placeRequest === request && !request.signal.aborted) showError(error.message);
      return;
    } finally {
      if (placeRequest === request) {
        placeRequest = undefined;
        setPlaceBusy(false);
      }
    }
  }
  const place = {id: editingPlace?.id ?? crypto.randomUUID(), name, address, minutes};
  if (mapsUrl) place.mapsUrl = mapsUrl;
  if (!persist(current => {
    const places = current.places.filter(entry => entry.id !== place.id);
    const index = current.places.findIndex(entry => entry.id === place.id);
    places.splice(index < 0 ? places.length : index, 0, place);
    return {...current, places};
  }, showError)) return;
  placeDialog.close();
  clearResults();
  notify('Place saved.');
});

byId('save').addEventListener('click', () => {
  const name = nameInput.value.trim();
  const location = origin.value.trim();
  if (!name || !location) {
    notify('Enter a flat name and location to save it.');
    (name ? origin : nameInput).focus();
    return;
  }
  const record = {
    id: selectedFlat?.id ?? crypto.randomUUID(), name, origin: location,
    savedAt: new Date().toISOString(), places: commutePlaces(),
  };
  if (!persist(current => ({...current, flats: [record, ...current.flats.filter(flat => flat.id !== record.id)]}))) return;
  selectedFlat = record;
  render();
  notify('Flat saved with its place list.');
});

function openSettings() {
  modalError(settingsDialog, '');
  settingsDialog.showModal();
}

function displayRoutes(results) {
  const issueMessages = {
    'location-unrecognized': 'Check the flat address and this place’s Google Maps link.',
    'no-driving-route': 'Google Maps found no driving route between these locations.',
    'google-route-error': 'Google Maps couldn’t calculate this route. Try again.',
    'missing-result': 'Google Maps didn’t return a result for this place. Try again.',
    'missing-duration': 'Google Maps returned a distance without a travel time.',
    'no-traffic-duration': 'Drive time excludes current traffic.',
  };
  const locationHint = byId('result-location-hint');
  const noneRecognized = results.every(route => route.issue === 'location-unrecognized');
  locationHint.textContent = noneRecognized
    ? 'Google Maps couldn’t recognize a location on any route. Try a link to the flat’s pin or use your current location at the flat.'
    : '';
  locationHint.hidden = !noneRecognized;
  byId('result-date').textContent = 'Driving · Checked ' + new Date().toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  byId('results').replaceChildren(...results.map(({place, meters, googleMinutes, issue}) => {
    const item = element('li');
    const label = element('div', undefined, 'row-label');
    label.append(element('strong', place.name));
    if (issueMessages[issue]) label.append(element('p', issueMessages[issue], 'muted'));
    item.append(label);
    const values = element('div', undefined, 'metrics');
    if (googleMinutes !== null) values.append(element('strong', formatDuration(googleMinutes)));
    if (meters !== null) {
      const distance = meters < 1000 ? meters + ' m' : (meters / 1000).toFixed(1) + ' km';
      values.append(element('p', distance, 'muted'));
    }
    if (place.minutes !== null) values.append(element('p', 'Usual time · ' + formatDuration(place.minutes), 'muted'));
    if (values.childElementCount) item.append(values);
    return item;
  }));
  byId('results-card').hidden = false;
}

byId('flat-form').addEventListener('submit', async event => {
  event.preventDefault();
  const location = origin.value.trim();
  const places = commutePlaces();
  if (!location) return notify('Enter the flat’s address or use your current location.');
  if (!places.length) return notify('Add a frequent place first.');
  clearResults();
  const id = requestId;
  calculate.disabled = true;
  calculate.textContent = 'Calculating…';
  try {
    const routes = await calculateRoutes(location, places);
    if (requestId === id) {
      displayRoutes(routes);
      if (routes.some(route => route.googleMinutes === null)) {
        notify('Some drive times are unavailable. Check the messages next to each place.');
      } else {
        notify('Commute estimates ready.');
      }
    }
  } catch (error) {
    if (requestId === id) notify(error.message);
  } finally {
    if (requestId === id) {
      calculate.disabled = false;
      calculate.textContent = 'Calculate commutes';
    }
  }
});

function showLocationStatus(message) {
  locationStatus.textContent = message;
  locationStatus.hidden = !message;
}

function clearLocationStatus() {
  locationRequestId += 1;
  locate.disabled = false;
  showLocationStatus('');
}

function getPosition(geolocation, enableHighAccuracy) {
  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(resolve, reject, {enableHighAccuracy, timeout: 15000, maximumAge: 0});
  });
}

function locationErrorMessage(error) {
  if (error.code === 1 || error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return 'Location access was denied. Allow location for this site in your browser and check that your phone’s location services are on.';
  }
  if (error.code === 3) {
    return 'Your phone took too long to find its location. Try again near a window or outdoors, or enter the address.';
  }
  return 'Your phone couldn’t determine its location. Check that location services are on, or enter the address.';
}

locate.addEventListener('click', async () => {
  if (!window.isSecureContext) {
    return showLocationStatus('Open the site’s HTTPS address to use your location, or enter the address.');
  }
  const policy = document.permissionsPolicy ?? document.featurePolicy;
  if (policy?.allowsFeature?.('geolocation') === false) {
    return showLocationStatus('This site blocks location access. Ask the site owner to check its Permissions-Policy header, or enter the address.');
  }
  const geolocation = navigator.geolocation;
  if (!geolocation) return showLocationStatus('Location access is unavailable in this browser. Enter the address.');

  const id = ++locationRequestId;
  locate.disabled = true;
  showLocationStatus('Finding your location…');
  try {
    let position;
    try {
      position = await getPosition(geolocation, true);
    } catch (error) {
      if (id !== locationRequestId) return;
      if (error.code !== 2 && error.code !== 3) throw error;
      showLocationStatus('Still looking. Trying standard location accuracy…');
      position = await getPosition(geolocation, false);
    }
    if (id !== locationRequestId) return;
    const {latitude, longitude, accuracy} = position.coords;
    origin.value = latitude.toFixed(6) + ', ' + longitude.toFixed(6);
    clearResults();
    showLocationStatus(accuracy > 100
      ? 'Approximate location added (within about ' + Math.round(accuracy) + ' m). Check that it matches the flat.'
      : 'Current location added.');
  } catch (error) {
    if (id === locationRequestId) showLocationStatus(locationErrorMessage(error));
  } finally {
    if (id === locationRequestId) locate.disabled = false;
  }
});

byId('export').addEventListener('click', () => {
  try {
    const saved = loadData(localStorage);
    const blob = new Blob([JSON.stringify(saved, null, 2)], {type: 'application/json'});
    const href = URL.createObjectURL(blob);
    const download = element('a');
    download.href = href;
    download.download = 'flat-scout-backup.json';
    download.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    modalError(settingsDialog, '');
  } catch {
    modalError(settingsDialog, 'Saved data could not be exported.');
  }
});

byId('import').addEventListener('click', () => backupFile.click());
backupFile.addEventListener('change', async () => {
  const [file] = backupFile.files;
  backupFile.value = '';
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('Choose a backup under 5 MB.');
    const backup = parseData(await file.text());
    if (persist(current => mergeData(current, backup), message => modalError(settingsDialog, message))) {
      clearResults();
      modalError(settingsDialog, '');
      settingsDialog.close();
      notify('Backup imported.');
    }
  } catch (error) {
    modalError(settingsDialog, error instanceof SyntaxError ? 'Choose a valid Flat Scout JSON backup.' : error.message);
  }
});

byId('settings').addEventListener('click', openSettings);
byId('backup-link').addEventListener('click', openSettings);
byId('add').addEventListener('click', () => openPlace(null));
origin.addEventListener('input', () => {
  clearLocationStatus();
  clearResults();
});
for (const control of document.querySelectorAll('[data-close]')) {
  control.addEventListener('click', () => control.closest('dialog').close());
}
window.addEventListener('storage', event => {
  if (event.key === dataKey || event.key === null) {
    refresh();
    clearResults();
  }
});
try {
  localStorage.removeItem('flat-scout:maps-key');
} catch {
  // If browser storage is unavailable, refresh reports the data access error.
}
refresh();
