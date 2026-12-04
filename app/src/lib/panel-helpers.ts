import {
  formatProvenanceDisplay,
  validatePanelEntryUrl as sdkValidatePanelEntryUrl,
  type AssetProvenanceInput,
  type ProvenanceDisplay,
} from "@mare-web/panel-sdk";
import type {
  PanelServiceRequirement,
  PanelUnavailableReason,
  PanelView,
  WebAssetInfo,
} from "../rpc/types";

export const SUPPORTED_PANEL_SLOTS = new Set(["main", "inspector"]);

export function isSupportedPanelSlot(slot: string): boolean {
  return SUPPORTED_PANEL_SLOTS.has(slot);
}

/**
 * Derive an opaque mount generation key for a panel view, supporting `asset_epoch`
 * as well as explicit `mount_generation` and `dist_digest` fallbacks.
 */
export function resolveMountGeneration(panel: PanelView): string {
  return panel.mount_generation ?? panel.asset_epoch ?? panel.dist_digest ?? "v1";
}

/**
 * Compute a canonical capability signature for `panel.methods` and `panel.requires_services`
 * so any dynamic grant change forces a full DISPOSE + remount.
 */
export function computePanelCapabilitySignature(panel: PanelView): string {
  const direct = Array.isArray(panel.methods)
    ? [...new Set(panel.methods.filter((m): m is string => typeof m === "string" && m.length > 0))].sort()
    : null;
  const requires = deriveAllowedMethodsFromRequires(panel.requires_services).sort();
  return JSON.stringify({ methods: direct, requires });
}

/**
 * Validate that a panel entry URL is a safe same-origin HTTP(S) path without fragments
 * and does not target reserved Workbench Shell or RPC routes.
 */
export function validatePanelEntryUrl(
  rawEntryUrl: string | undefined | null,
  exactParentOrigin: string,
): string {
  return sdkValidatePanelEntryUrl(rawEntryUrl, exactParentOrigin);
}

export function deriveAllowedMethodsFromRequires(
  requires?: readonly PanelServiceRequirement[],
): string[] {
  if (!Array.isArray(requires) || requires.length === 0) return [];
  const methods = new Set<string>();
  for (const req of requires) {
    if (!req || typeof req.service !== "string" || !req.service || !Array.isArray(req.methods)) {
      continue;
    }
    for (const method of req.methods) {
      if (typeof method !== "string" || !method || method === "*") continue;
      methods.add(method.includes(".") ? method : `${req.service}.${method}`);
    }
  }
  return [...methods];
}

/**
 * Resolve Core-authorized panel methods (#35):
 * Prefer explicit server-computed `panel.methods` (even when `[]` for read-only callers),
 * falling back to required-only `requires_services[].methods` only on legacy hosts where
 * `panel.methods` is absent. Never implicitly expand `optional_methods`.
 */
export function resolvePanelAllowedMethods(
  panel: Pick<PanelView, "methods" | "requires_services">,
): string[] {
  if (Array.isArray(panel.methods)) {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const method of panel.methods) {
      if (typeof method === "string" && method.length > 0 && !seen.has(method)) {
        seen.add(method);
        out.push(method);
      }
    }
    return out;
  }
  return deriveAllowedMethodsFromRequires(panel.requires_services);
}

export function hasPanelMethod(
  panel: Pick<PanelView, "methods" | "requires_services">,
  method: string,
): boolean {
  return resolvePanelAllowedMethods(panel).includes(method);
}

export function findAssetForPanel(
  panel: PanelView,
  assets?: readonly WebAssetInfo[],
): WebAssetInfo | undefined {
  if (!assets || assets.length === 0) return undefined;
  if (panel.asset_id) {
    const byId = assets.find((a) => a.asset_id === panel.asset_id);
    if (byId) return byId;
  }
  if (panel.asset_epoch) {
    const byPluginEpoch = assets.find(
      (a) => a.plugin === panel.plugin && a.asset_epoch === panel.asset_epoch,
    );
    if (byPluginEpoch) return byPluginEpoch;
    const byEpoch = assets.find((a) => a.asset_epoch === panel.asset_epoch);
    if (byEpoch) return byEpoch;
  }
  if (panel.entry_url) {
    const byPrefix = assets.find((a) => {
      if (a.plugin !== panel.plugin || !a.prefix) return false;
      const prefix = a.prefix.endsWith("/") ? a.prefix : `${a.prefix}/`;
      return panel.entry_url === a.prefix || panel.entry_url!.startsWith(prefix);
    });
    if (byPrefix) return byPrefix;
  }
  if (panel.dist_digest) {
    const byPluginDigest = assets.find(
      (a) => a.plugin === panel.plugin && a.dist_digest === panel.dist_digest,
    );
    if (byPluginDigest) return byPluginDigest;
    const byDigest = assets.find((a) => a.dist_digest === panel.dist_digest);
    if (byDigest) return byDigest;
  }
  return assets.find((a) => a.plugin === panel.plugin);
}

export function resolvePanelProvenance(
  panel: PanelView,
  assets?: readonly WebAssetInfo[],
): ProvenanceDisplay {
  const asset = findAssetForPanel(panel, assets);
  const nested = panel.provenance;
  const input: AssetProvenanceInput = {
    provenance_status: nested?.status ?? panel.provenance_status ?? asset?.provenance_status,
    dist_digest: panel.dist_digest ?? asset?.dist_digest,
    content_hash: panel.content_hash ?? asset?.content_hash,
    content_hash_status: panel.content_hash_status ?? asset?.content_hash_status,
    commit: nested?.commit ?? panel.commit ?? asset?.commit,
    locked_commit: nested?.locked_commit ?? panel.locked_commit ?? asset?.locked_commit,
    branch: nested?.branch ?? panel.branch ?? asset?.branch,
    local: nested?.local ?? panel.local ?? asset?.local,
    dirty: nested?.dirty ?? panel.dirty ?? asset?.dirty,
    source_commit: nested?.source_commit ?? panel.source_commit ?? asset?.source_commit,
    release_tag: nested?.release_tag ?? panel.release_tag ?? asset?.release_tag,
    assets_missing: panel.assets_missing ?? asset?.assets_missing,
  };
  return formatProvenanceDisplay(input);
}

function classifyUnavailableCodeFromProse(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("remote_admin")) return "remote_admin_required";
  if (lower.includes("capability")) return "capability_missing";
  if (lower.includes("method")) return "method_unavailable";
  if (lower.includes("integrity")) return "integrity_failed";
  if (lower.includes("asset")) return "assets_missing";
  if (lower.includes("permission")) return "permission_denied";
  if (lower.includes("reload")) return "reloading";
  if (lower.includes("service") || lower.includes("kernel")) return "service_missing";
  return "unavailable";
}

export function formatUnavailableReason(
  raw: string | PanelUnavailableReason | undefined,
): { code: string; detail: string } {
  if (!raw) {
    return { code: "unavailable", detail: "Panel is currently unavailable" };
  }
  if (typeof raw === "string") {
    return { code: classifyUnavailableCodeFromProse(raw), detail: raw };
  }
  const code = raw.code || "unavailable";
  if (raw.message) {
    return { code, detail: raw.message };
  }
  const parts: string[] = [];
  if (raw.service) parts.push(`service: ${raw.service}`);
  if (raw.method) parts.push(`method: ${raw.method}`);
  if (raw.capability) parts.push(`capability: ${raw.capability}`);
  if (parts.length > 0) {
    return { code, detail: parts.join(" · ") };
  }
  switch (code) {
    case "remote_admin_required":
      return { code, detail: "Requires local loopback or remote_admin permission" };
    case "service_missing":
      return { code, detail: "Required service is not active in this scope" };
    case "method_unavailable":
      return { code, detail: "Required service method is unavailable" };
    case "capability_missing":
      return { code, detail: "Required service capability is missing" };
    case "permission_denied":
      return { code, detail: "Caller lacks permission for this panel" };
    case "assets_missing":
      return { code, detail: "Panel static assets are missing or unbuilt" };
    case "integrity_failed":
      return { code, detail: "Panel asset integrity verification failed" };
    case "reloading":
      return { code, detail: "Plugin is reloading" };
    default:
      return { code, detail: code };
  }
}

export function panelKeyString(key: { plugin: string; panel_id: string }): string {
  return `${key.plugin}\u0000${key.panel_id}`;
}

const utf8Encoder = new TextEncoder();

export function compareUtf8Strings(a: string, b: string): number {
  const ab = utf8Encoder.encode(a);
  const bb = utf8Encoder.encode(b);
  const minLen = Math.min(ab.length, bb.length);
  for (let i = 0; i < minLen; i++) {
    const diff = ab[i]! - bb[i]!;
    if (diff !== 0) return diff;
  }
  return ab.length - bb.length;
}

export function sortPanelsDeterministic(panels: readonly PanelView[]): PanelView[] {
  return [...panels].sort((a, b) => {
    const orderDiff = (a.order ?? 0) - (b.order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    const pluginDiff = compareUtf8Strings(a.plugin, b.plugin);
    if (pluginDiff !== 0) return pluginDiff;
    return compareUtf8Strings(a.panel_id, b.panel_id);
  });
}
