import Bonjour from 'bonjour-service';
import type { EventEmitter } from 'node:events';

export function advertise(o: { name: string; computerId: string; port: number }): () => void {
  const log = (error: unknown) => console.error('Chill Mirroring discovery failed', error);
  let bonjour: Bonjour | undefined;
  function stop() {
    const instance = bonjour;
    bonjour = undefined;
    if (!instance) return;
    try {
      instance.unpublishAll((error?: Error) => {
        if (error) log(error);
        try { instance.destroy(); } catch (error) { log(error); }
      });
    } catch (error) {
      log(error);
      try { instance.destroy(); } catch (error) { log(error); }
    }
  }
  try {
    bonjour = new Bonjour({}, log);
    // bonjour-service 1.4 forwards response errors to its callback, but its
    // multicast-dns emitter exposes socket and membership failures separately.
    type SendCallback = (error?: Error) => void;
    type Send = (packet: unknown, destination?: unknown, callback?: SendCallback) => void;
    const { server: { mdns } } = bonjour as unknown as {
      server: { mdns: EventEmitter & { send: Send } };
    };
    mdns.on('error', log);
    mdns.on('warning', log);
    // The registry's probe and announcement callbacks ignore send failures.
    const send = mdns.send.bind(mdns);
    mdns.send = (packet, destination, callback) => {
      const done = typeof destination === 'function' ? destination as SendCallback : callback;
      const address = typeof destination === 'function' ? undefined : destination;
      send(packet, address, error => {
        if (error) log(error);
        done?.(error);
      });
    };
    const service = bonjour.publish({
      name: o.name, type: 'chillmirroring', protocol: 'tcp', port: o.port,
      txt: { v: '1', id: o.computerId },
    });
    service.on('error', log);
  } catch (error) {
    log(error);
    stop();
  }
  return stop;
}
