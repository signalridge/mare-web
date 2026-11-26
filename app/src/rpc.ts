// Minimal JSON-RPC 2.0 client over the host WebSocket (/rpc).
// Auth comes from the host session cookie set by `mare web url`.
type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

export class Rpc {
  private ws: WebSocket;
  private next = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, Set<(params: unknown) => void>>();
  readonly ready: Promise<void>;

  constructor(url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`) {
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve(), { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => this.onMessage(JSON.parse(String(ev.data))));
  }

  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    const id = this.next++;
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return new Promise<T>((resolve, reject) =>
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }),
    );
  }

  on(method: string, fn: (params: unknown) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  private onMessage(msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: unknown }) {
    if (msg.id !== undefined && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(msg.error) : p.resolve(msg.result);
    } else if (msg.method) {
      this.listeners.get(msg.method)?.forEach((fn) => fn(msg.params));
    }
  }
}
