// Moves a tile into a window of its own. The tile is the same element, never a copy, so its
// video keeps the stream, the peer connection and the mute choice.
export function popOut(tile: HTMLElement, title: string, onClosed: () => void): { close(): void } | null {
  const win = window.open('about:blank');
  if (!win) return null;
  const doc = win.document;
  doc.title = title;
  doc.body.className = 'own-window';
  const sheet = doc.createElement('link');
  sheet.rel = 'stylesheet';
  // The new window's own address is about:blank, so a relative address would find nothing.
  sheet.href = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')!.href;
  doc.head.append(sheet);
  doc.body.append(doc.adoptNode(tile));
  // A video pauses when it changes document.
  const video = tile.querySelector('video')!;
  if (video.srcObject) void video.play().catch(() => {});

  let open = true;
  // The app puts the tile back into the grid, which also plays the video again.
  const finish = () => {
    open = false;
    win.removeEventListener('pagehide', onHide);
    document.adoptNode(tile);
  };
  const onHide = () => { finish(); onClosed(); };
  win.addEventListener('pagehide', onHide);
  return { close() { if (open) { finish(); win.close(); } } };
}
