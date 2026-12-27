export type LayoutName = 'standard' | 'side' | 'big';

export function layoutRows(name: LayoutName, count: number): { big: boolean; rows: number[] } {
  if (count === 0) return { big: false, rows: [] };
  if (name === 'side') return { big: false, rows: [count] };

  const big = name === 'big';
  let remaining = big ? count - 1 : count;
  const perRow = big ? (remaining > 3 ? 2 : 1) : Math.ceil(Math.sqrt(count));
  const rows: number[] = [];
  while (remaining > 0) {
    const size = Math.min(perRow, remaining);
    rows.push(size);
    remaining -= size;
  }
  return { big, rows };
}
