import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Settings } from './settings.ts';

export function issueToken(s: Settings, deviceId: string, name: string): string {
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  Object.defineProperty(s.trusted, deviceId, {
    value: { name, tokenHash }, writable: true, enumerable: true, configurable: true,
  });
  return token;
}

export function isTrusted(s: Settings, deviceId: string, token?: string): boolean {
  if (typeof token !== 'string' || !Object.hasOwn(s.trusted, deviceId)) return false;
  const hash = s.trusted[deviceId]?.tokenHash;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) return false;
  return timingSafeEqual(Buffer.from(hash, 'hex'), createHash('sha256').update(token).digest());
}
