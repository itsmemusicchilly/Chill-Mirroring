const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (callback) => {
  ipcRenderer.on(channel, (_, value) => callback(value));
};
const send = (channel) => (value) => ipcRenderer.send(channel, value);

contextBridge.exposeInMainWorld('relay', {
  onConfig: listen('config'),
  onOffer: listen('offer'),
  onIce: listen('ice-to-page'),
  onFirstPacket: listen('first-packet'),
  answer: send('answer'),
  ice: send('ice-to-main'),
  connected: send('connected'),
  result: send('result')
});
