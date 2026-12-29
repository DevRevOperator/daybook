// Deliberately independent of storage.js, Google sign-in, and planner APIs.
import config from './config.js';

const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

export async function requestPairing(call = agentRpc) {
  const device = hex(crypto.getRandomValues(new Uint8Array(32)));
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const result = await call('start', { device_digest: await digest(device), token_digest: await digest(token) });
  if (!result || !/^[A-F0-9]{12}$/.test(result.code) || !Date.parse(result.expiresAt)) return null;
  return { device, token, code: result.code, expiresAt: result.expiresAt };
}

export async function agentRpc(action, args) {
  if (!['start', 'claim', 'read', 'poll', 'plan_poll', 'disconnect', 'change'].includes(action) || config.mode !== 'cloud') {
    throw new Error('Agent access unavailable.');
  }
  const response = await fetch(config.supabaseUrl + '/rest/v1/rpc/daybook_agent_' + action, {
    method: 'POST', body: JSON.stringify(args), credentials: 'omit', redirect: 'error',
    headers: { apikey: config.publishableKey, 'Content-Type': 'application/json' },
    cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error('Could not verify access.');
  return response.status === 204 ? null : response.json();
}

// Persist only this browser's pairing, never any planner content. Namespaced
// to the specific deployment so a different project cannot reuse the record.
export async function pairingStore() {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('daybook.agent.' + config.supabaseUrl, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('pairing');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  const record = (mode, run) => new Promise((resolve, reject) => {
    const tx = db.transaction('pairing', mode);
    const request = run(tx.objectStore('pairing'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
  return {
    get: () => record('readonly', store => store.get('session')),
    save: data => record('readwrite', store => store.put(data, 'session')),
    clear: () => record('readwrite', store => store.delete('session'))
  };
}
