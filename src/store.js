// MongoDB storage. Collections: connections (_id = connection id), events (alert log), state (docs: billing, auth, run), settings ({_id:'main'})
const { MongoClient } = require('mongodb');
const URL = process.env.MONGO_URL || 'mongodb://127.0.0.1:27019';
const DBNAME = process.env.MONGO_DB || 'airtel';
let client = null; const C = {}; let settingsCache = {};
const strip = d => { if (d) delete d._id; return d; };

async function init() {
  client = new MongoClient(URL, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const d = client.db(DBNAME);
  C.connections = d.collection('connections'); C.events = d.collection('events');
  C.state = d.collection('state'); C.settings = d.collection('settings');
  await C.events.createIndex({ ts: -1 });
  await C.events.createIndex({ at: 1 }, { expireAfterSeconds: 365 * 24 * 3600 });
  settingsCache = strip(await C.settings.findOne({ _id: 'main' })) || {};
}
const close = () => client && client.close();
const ping = () => client.db(DBNAME).command({ ping: 1 });

const settings = () => settingsCache;
async function setSettings(patch) {
  settingsCache = { ...settingsCache, ...patch };
  await C.settings.updateOne({ _id: 'main' }, { $set: patch }, { upsert: true });
}

const connections = async () => (await C.connections.find().sort({ price: 1, _id: 1 }).toArray()).map(d => ({ id: d._id, ...strip(d) }));
// Scanning only $sets scraped fields, so label/contacts edited in the UI are never overwritten.
const upsertConnection = (id, fields) => C.connections.updateOne({ _id: id }, { $set: fields, $setOnInsert: { label: '', contacts: [], monitor: true, flags: {}, seenSR: [] } }, { upsert: true });
const updateConnection = (id, fields) => C.connections.updateOne({ _id: id }, { $set: fields });
const getConnection = async id => { const d = await C.connections.findOne({ _id: id }); return d && { id: d._id, ...strip(d) }; };

const getState = async k => strip(await C.state.findOne({ _id: k })) || {};
const setState = (k, patch) => C.state.updateOne({ _id: k }, { $set: patch }, { upsert: true });

async function addEvent(e) { const at = new Date(); await C.events.insertOne({ ...e, ts: at.getTime(), at }); }
const events = async (n = 60) => (await C.events.find().sort({ ts: -1 }).limit(n).toArray()).map(strip);

module.exports = { init, close, ping, settings, setSettings, connections, upsertConnection, updateConnection, getConnection, getState, setState, addEvent, events };
