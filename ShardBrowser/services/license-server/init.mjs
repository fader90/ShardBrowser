import { generateKeyPairSync, randomBytes, createPublicKey } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

// Never regenerate an existing owner's key: doing so strands shipped clients.
const dir = resolve(process.argv[2] || 'owner');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const keyPath = join(dir, 'license-private.pem');
if (!existsSync(keyPath)) {
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
}
const publicKey = createPublicKey(readFileSync(keyPath)).export({ type: 'spki', format: 'pem' });
writeFileSync(join(dir, 'client-config.json'), JSON.stringify({ server_url: '', public_key: publicKey }, null, 2) + '\n');
const env = join(dir, 'server.env');
if (!existsSync(env)) writeFileSync(env, `ADMIN_TOKEN=${randomBytes(32).toString('hex')}\nLICENSE_PRIVATE_KEY_FILE=./owner/license-private.pem\nPUBLISH_ADDRESS=127.0.0.1\n`, { mode: 0o600, flag: 'wx' });
console.log(`授权私钥和管理令牌已保存到 ${dir}，未输出秘密。请备份该目录并保持私有。`);
console.log(`客户端只使用 ${join(dir, 'client-config.json')} 中的公钥。`);
