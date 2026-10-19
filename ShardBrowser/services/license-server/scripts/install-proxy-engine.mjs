import { mkdtempSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const version = '1.14.3';
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const checksum = { amd64: 'e2bdf179c15a3652955dc44867e33ca0965c9c9b91b34267dcc5a5d639a5feee', arm64: '29dae24d76bea3bc62d07dd3e60cfc12003de7debbd6b768df9be9c68360174e' }[arch];
if (process.platform !== 'linux' || !checksum) throw new Error('Unsupported proxy engine platform');
const name = `sing-box-${version}-linux-${arch}`;
const temp = mkdtempSync(join(tmpdir(), 'niuniu-probe-engine-'));
try {
  const response = await fetch(`https://github.com/SagerNet/sing-box/releases/download/v${version}/${name}.tar.gz`, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Engine download HTTP ' + response.status);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== checksum) throw new Error('Engine checksum mismatch');
  const file = join(temp, 'engine.tar.gz'); writeFileSync(file, archive);
  execFileSync('tar', ['-xzf', file, '-C', temp]);
  copyFileSync(join(temp, name, 'sing-box'), '/usr/local/bin/sing-box'); chmodSync('/usr/local/bin/sing-box', 0o755);
  const license = await fetch(`https://raw.githubusercontent.com/SagerNet/sing-box/v${version}/LICENSE`, { signal: AbortSignal.timeout(30000) });
  if (!license.ok) throw new Error('Engine license download HTTP ' + license.status);
  mkdirSync('/usr/local/share/licenses/sing-box', { recursive: true });
  writeFileSync('/usr/local/share/licenses/sing-box/COPYING', await license.text());
} finally { rmSync(temp, { recursive: true, force: true }); }
