import { describe, expect, test } from "bun:test";
import { buildSessionCatalogKey, createPanelsSlice } from "../src/state/panelsSlice";
import { HOST_CATALOG_KEY, type StoreContext } from "../src/state/storeTypes";

const catalog = (service: string, scope: "host" | "session") => ({
  data: [{ name: service, methods: { snapshot: { scope, parameters: { type: "object", properties: {} } } } }],
});

describe("services.list catalog refresh (#155)", () => {
  test("overlapping host and session services.list fetches both commit", async () => {
    const pending: Array<{ params: any; resolve: (v: unknown) => void }> = [];
    const runtime = { inflightServicesByTarget: new Map(), serviceCatalogs: new Map() };
    const ctx = {
      rpc: {
        call: (method: string, params: any) => {
          expect(method).toBe("services.list");
          return new Promise((resolve) => pending.push({ params, resolve }));
        },
      },
      signals: {
        connectionGeneration: () => 1,
        activeSession: () => ({ session_id: "s1", session_epoch: "ep1" }),
        serverMethods: () => ["services.list"],
      },
      runtime,
      actions: {},
    } as unknown as StoreContext;
    const { refreshServiceCatalog } = createPanelsSlice(ctx);

    const host = refreshServiceCatalog({ scope: "host" });
    const session = refreshServiceCatalog({ scope: "session", sessionId: "s1", sessionEpoch: "ep1" });
    await Bun.sleep(0);
    expect(pending.map((p) => p.params)).toEqual([{}, { session_id: "s1" }]);

    // The host response lands after the session fetch started; it must still commit.
    pending[0]!.resolve(catalog("hostsvc", "host"));
    pending[1]!.resolve(catalog("sessvc", "session"));
    await Promise.all([host, session]);

    const sessionKey = buildSessionCatalogKey("s1", "ep1");
    expect(runtime.serviceCatalogs.get(HOST_CATALOG_KEY)?.has("hostsvc.snapshot")).toBe(true);
    expect(runtime.serviceCatalogs.get(sessionKey)?.has("sessvc.snapshot")).toBe(true);
    expect(runtime.inflightServicesByTarget.size).toBe(0);
  });
});
