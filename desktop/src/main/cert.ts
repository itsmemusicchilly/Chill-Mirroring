import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID, X509Certificate, createPrivateKey } from 'node:crypto';
import { join } from 'node:path';
import selfsigned from 'selfsigned';

export async function loadOrCreateCert(dir: string): Promise<{ key: string; cert: string }> {
  await mkdir(dir, { recursive: true });
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  try {
    const [key, cert] = await Promise.all([readFile(keyPath, 'utf8'), readFile(certPath, 'utf8')]);
    try {
      if (!new X509Certificate(cert).checkPrivateKey(createPrivateKey(key))) {
        throw new Error('Certificate and private key do not match');
      }
      return { key, cert };
    } catch (error) {
      console.error('Invalid certificate pair; regenerating', error);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const notBeforeDate = new Date();
  const notAfterDate = new Date(notBeforeDate);
  notAfterDate.setUTCFullYear(notAfterDate.getUTCFullYear() + 10);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'Chill Mirroring' }], {
    keyType: 'rsa', keySize: 2048, algorithm: 'sha256', notBeforeDate, notAfterDate,
  });
  const suffix = `.${randomUUID()}.tmp`;
  const keyTemp = keyPath + suffix;
  const certTemp = certPath + suffix;
  try {
    await writeFile(keyTemp, pems.private, { mode: 0o600, flag: 'wx' });
    await writeFile(certTemp, pems.cert, { flag: 'wx' });
    await rename(keyTemp, keyPath);
    await rename(certTemp, certPath);
  } finally {
    await Promise.all([rm(keyTemp, { force: true }), rm(certTemp, { force: true })]);
  }
  return { key: pems.private, cert: pems.cert };
}
