// Spawned only by the isolated Rust integration test; never in the Docker image.
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createLicenseServer } from '../server.mjs';
const dataDir = process.argv[2];
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const server = createLicenseServer({ dataDir, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), adminToken: 'fixture-only-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', clock: () => existsSync(join(dataDir, 'time')) ? Number(readFileSync(join(dataDir, 'time'), 'utf8')) : Math.floor(Date.now() / 1000) });
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ server: 'http://127.0.0.1:' + server.address().port, public_key: publicKey.export({ type: 'spki', format: 'pem' }) })));
