// Phone notifications through the browser's own push service (Apple's, for an iPhone home-screen
// app). Keys and the list of signed-up devices live in ~/.chief/push.json, outside state.json,
// because the subscription addresses are what lets anyone send to the device.
import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { HOME, bus, changed, state, uid } from './store.ts';
import { hide, reveal } from './secrets.ts';
import { wanted, type Notice } from './notify.ts';
import { tailnet } from './tailnet.ts';

interface Device {
  id: string;
  name: string;
  createdAt: number;
  sub: webpush.PushSubscription;
}

const FILE = path.join(HOME, 'push.json');
let data: { publicKey: string; privateKey: string; devices: Device[] };

function save() {
  const tmp = FILE + '.tmp';
  // The private key (what lets anyone send to your devices) is in the Keychain.
  fs.writeFileSync(tmp, JSON.stringify({ ...data, privateKey: hide('push.privateKey', data.privateKey) }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  state.pushDevices = data.devices.map(({ id, name, createdAt }) => ({ id, name, createdAt }));
  changed();
}

function load() {
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    data.privateKey = reveal('push.privateKey', data.privateKey)!;
  } catch {
    const keys = webpush.generateVAPIDKeys();
    data = { publicKey: keys.publicKey, privateKey: keys.privateKey, devices: [] };
  }
  save();
}

export const publicKey = () => data.publicKey;

export function addDevice(sub: webpush.PushSubscription, name: string) {
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('Not a push subscription');
  const existing = data.devices.find((d) => d.sub.endpoint === sub.endpoint);
  if (existing) {
    existing.sub = sub;
    existing.name = name || existing.name;
  } else data.devices.push({ id: uid('dv'), name: name.slice(0, 60) || 'Phone', createdAt: Date.now(), sub });
  save();
  return (existing ?? data.devices[data.devices.length - 1]).id;
}

export function removeDevice(idOrEndpoint: string) {
  data.devices = data.devices.filter((d) => d.id !== idOrEndpoint && d.sub.endpoint !== idOrEndpoint);
  save();
}

async function send(d: Device, payload: object) {
  // The contact address push services ask for: this Chief's own address, nothing personal.
  const subject = tailnet.url || 'https://localhost';
  try {
    await webpush.sendNotification(d.sub, JSON.stringify(payload), {
      vapidDetails: { subject, publicKey: data.publicKey, privateKey: data.privateKey },
      TTL: 6 * 3600,
      urgency: 'high',
    });
    return true;
  } catch (e: any) {
    // 404/410: the phone unsubscribed or the app was removed.
    if (e?.statusCode === 404 || e?.statusCode === 410) removeDevice(d.id);
    else console.error('[chief] push to', d.name, 'failed:', e?.statusCode ?? '', e?.body ?? e?.message ?? e);
    return false;
  }
}

export async function pushTest(id?: string) {
  const targets = data.devices.filter((d) => !id || d.id === id);
  if (!targets.length) throw new Error('No phone has turned on notifications yet.');
  const ok = await Promise.all(targets.map((d) => send(d, { title: 'Chief', body: 'Notifications are working.', tag: 'test' })));
  return { sent: ok.filter(Boolean).length, of: targets.length };
}

export function startPush() {
  load();
  bus.on('notify', (n: Notice) => {
    const mode = state.settings.phoneNotifications;
    if (state.mock || !(n.reason === 'approval' ? mode !== 'off' : wanted(mode, n.reason))) return;
    for (const d of data.devices) void send(d, { title: n.title, body: n.body, tag: n.reason === 'update' ? 'update' : undefined, url: n.url });
  });
}
