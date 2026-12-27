export function placePhone(order: string[], id: string): string[] {
  return order.includes(id) ? [...order] : [...order, id];
}

export function swapPhones(order: string[], a: string, b: string): string[] {
  if (!order.includes(a) || !order.includes(b)) return [...order];
  return order.map(id => id === a ? b : id === b ? a : id);
}
