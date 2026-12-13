export type MockListenerMap = Map<string, Set<(event: any) => void>>;

export function addMockListener(
  map: MockListenerMap,
  type: string,
  listener: (event: any) => void,
): void {
  let listeners = map.get(type);
  if (!listeners) {
    listeners = new Set();
    map.set(type, listeners);
  }
  listeners.add(listener);
}

export function removeMockListener(
  map: MockListenerMap,
  type: string,
  listener: (event: any) => void,
): void {
  map.get(type)?.delete(listener);
}
