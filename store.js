// Criptarea datelor locale: PBKDF2-SHA256 (310 000 iterații) → cheie AES-GCM 256.
// Cheia rămâne doar în memorie, cât timp aplicația e deblocată.

const enc = new TextEncoder(), dec = new TextDecoder();
export const ITER = 310000;

const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export function newSalt() { return crypto.getRandomValues(new Uint8Array(16)); }

export async function deriveKey(secret, salt, iterations = ITER) {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function seal(obj, key, salt, iterations = ITER) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return { app: 'memento-plati', v: 1, kdf: 'PBKDF2-SHA256', it: iterations, salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}

// Întoarce { obj, key, salt } sau aruncă eroare la secret greșit
export async function unseal(blob, secret) {
  if (!blob || blob.app !== 'memento-plati' || !blob.ct) throw new Error('Fișier necunoscut');
  const salt = unb64(blob.salt), key = await deriveKey(secret, salt, blob.it || ITER);
  let pt;
  try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.ct)); }
  catch { throw new Error('PIN sau parolă greșită'); }
  return { obj: JSON.parse(dec.decode(pt)), key, salt };
}
