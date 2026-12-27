import { layoutRows, type LayoutName } from '../shared/layout.ts';

type Movable = Element & { moveBefore?(node: Node, child: Node | null): void };

// moveBefore keeps a <video> playing and keeps focus. It throws for a tile that isn't in the
// page yet, and doesn't exist in older Chromium; append() is fine for both.
function move(parent: Element, node: Element): void {
  try {
    (parent as Movable).moveBefore!(node, null);
  } catch {
    parent.append(node);
  }
}

// Builds the new rows next to the old ones, moves every tile across, then drops the old rows.
// A tile is never removed from the page on the way, so no video is recreated.
export function renderGrid(root: HTMLElement, tiles: HTMLElement[], layout: LayoutName): void {
  const { big, rows } = layoutRows(layout, tiles.length);
  const old = [...root.children].filter(el => !tiles.includes(el as HTMLElement));
  let next = 0;

  const fill = (parent: Element, counts: number[]) => {
    for (const count of counts) {
      const row = document.createElement('div');
      row.className = 'row';
      parent.append(row);
      for (const tile of tiles.slice(next, next += count)) move(row, tile);
    }
  };

  root.dataset.layout = layout;
  if (big) {
    move(root, tiles[0]!);
    next = 1;
    if (rows.length > 0) {
      const side = document.createElement('div');
      side.className = 'side';
      root.append(side);
      fill(side, rows);
    }
  } else {
    fill(root, rows);
  }
  for (const el of old) el.remove();

  // Without moveBefore, the browser pauses a video that was taken out of the page.
  setTimeout(() => {
    for (const tile of tiles) {
      const video = tile.querySelector('video');
      // A later move can interrupt play(); the render that caused it tries again.
      if (video?.paused && video.srcObject) void video.play().catch(() => {});
    }
  }, 0);
}
