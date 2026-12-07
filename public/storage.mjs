export const dataKey = 'flat-scout:data:v1';
const blank = () => ({version: 1, places: [], flats: []});
const string = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function placeRecord(place) {
  if (!place || !string(place.id, 100) || !string(place.name, 100) || !string(place.address, 300) ||
      (place.minutes !== null && (!Number.isInteger(place.minutes) || place.minutes < 0 || place.minutes > 10080))) {
    throw new Error('The backup contains an invalid place.');
  }
  const {id, name, address, minutes, mapsUrl} = place;
  if (mapsUrl !== undefined && !string(mapsUrl, 4096)) {
    throw new Error('The backup contains an invalid Maps URL.');
  }
  return mapsUrl === undefined ? {id, name, address, minutes} : {id, name, address, minutes, mapsUrl};
}

function flatRecord(flat) {
  if (!flat || !string(flat.id, 100) || !string(flat.name, 100) || !string(flat.origin, 4096) ||
      !string(flat.savedAt, 40) || !Number.isFinite(Date.parse(flat.savedAt)) || !Array.isArray(flat.places)) {
    throw new Error('The backup contains an invalid flat.');
  }
  const {id, name, origin, savedAt, places} = flat;
  return {id, name, origin, savedAt, places: places.map(placeRecord)};
}

export function parseData(raw) {
  const backup = JSON.parse(raw);
  if (backup?.version !== 1 || !Array.isArray(backup.places) || !Array.isArray(backup.flats)) {
    throw new Error('Choose a Flat Scout backup file.');
  }
  return {version: 1, places: backup.places.map(placeRecord), flats: backup.flats.map(flatRecord)};
}

export function loadData(storage) {
  const raw = storage.getItem(dataKey);
  return raw === null ? blank() : parseData(raw);
}

export function updateData(storage, update) {
  const next = update(loadData(storage));
  storage.setItem(dataKey, JSON.stringify(next));
  return next;
}

function mergeRecords(current, incoming) {
  const records = new Map(current.map(record => [record.id, record]));
  for (const record of incoming) {
    if (!records.has(record.id)) records.set(record.id, record);
  }
  return [...records.values()];
}

export function mergeData(current, incoming) {
  return {
    version: 1,
    places: mergeRecords(current.places, incoming.places),
    flats: mergeRecords(current.flats, incoming.flats),
  };
}
