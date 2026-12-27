export const PORT = 47100, MAX_MESSAGE_BYTES = 65536;

export type Ice = { type: 'ice'; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };
export type PhoneMessage =
  | { type: 'hello'; v: 1; deviceId: string; name: string; audio: boolean; token?: string }
  | { type: 'offer'; sdp: string } | Ice | { type: 'stop' };
export type ComputerMessage =
  | { type: 'pending' } | { type: 'accepted'; token: string } | { type: 'declined' }
  | { type: 'answer'; sdp: string } | Ice | { type: 'stop' };

export function cleanName(name: string): string {
  return Array.from(name.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()).slice(0, 64).join('');
}

export function parsePhoneMessage(raw: string): PhoneMessage | null {
  if (new TextEncoder().encode(raw).length > MAX_MESSAGE_BYTES) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const message = parsed as Record<string, unknown>;
  switch (message.type) {
    case 'hello': {
      const { v, deviceId, name, audio, token } = message;
      if (v !== 1 || typeof deviceId !== 'string'
        || deviceId.length !== 36
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deviceId)
        || typeof name !== 'string' || typeof audio !== 'boolean'
        || (token !== undefined && typeof token !== 'string')) return null;

      const cleaned = cleanName(name);
      if (!cleaned) return null;
      return { type: 'hello', v, deviceId, name: cleaned, audio, ...(token === undefined ? {} : { token }) };
    }
    case 'offer':
      return typeof message.sdp === 'string' ? { type: 'offer', sdp: message.sdp } : null;
    case 'ice': {
      const { candidate, sdpMid, sdpMLineIndex } = message;
      if (typeof candidate !== 'string'
        || (sdpMid !== null && typeof sdpMid !== 'string')
        || (sdpMLineIndex !== null && (typeof sdpMLineIndex !== 'number'
          || !Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0))) return null;
      return { type: 'ice', candidate, sdpMid, sdpMLineIndex };
    }
    case 'stop':
      return { type: 'stop' };
    default:
      return null;
  }
}
