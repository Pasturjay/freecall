// Run once: node scripts/gen-vapid.mjs
// Prints the two values to add in Cloudflare Pages (Settings, Variables and Secrets). Keep the private one secret.
import { generateKeyPairSync } from 'node:crypto';
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pub = publicKey.export({ format: 'jwk' }), prv = privateKey.export({ format: 'jwk' });
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
console.log('VAPID_PUBLIC_KEY=' + raw.toString('base64url'));
console.log('VAPID_PRIVATE_KEY=' + prv.d);
