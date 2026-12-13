#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
export const SCHEMA_PATH = resolve(REPO_ROOT, "app/src/rpc/schema.json");
export const GENERATED_PATH = resolve(REPO_ROOT, "app/src/rpc/generated.ts");

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

interface JsonSchema {
  $ref?: string;
  title?: string;
  description?: string;
  type?: string | string[];
  const?: JsonValue;
  enum?: JsonValue[];
  oneOf?: Array<JsonSchema | boolean>;
  anyOf?: Array<JsonSchema | boolean>;
  allOf?: Array<JsonSchema | boolean>;
  properties?: Record<string, JsonSchema | boolean>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: boolean | JsonSchema;
  [key: string]: unknown;
}

function unescapePointerSegment(seg: string): string {
  return seg.replace(/~1/g, "/").replace(/~0/g, "~");
}

export function resolvePointer(root: unknown, pointer: string): unknown {
  if (!pointer.startsWith("#")) {
    throw new Error(`Unsupported non-local JSON pointer: ${pointer}`);
  }
  const rest = pointer.slice(1);
  if (!rest || rest === "/") return root;
  const parts = rest.split("/").slice(1).map(unescapePointerSegment);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      throw new Error(`Unresolved JSON pointer '${pointer}' at segment '${part}'`);
    }
  }
  return cur;
}

function formatKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function primitiveType(t: string): string {
  switch (t) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return "unknown[]";
    case "object":
      return "Record<string, unknown>";
    default:
      return "unknown";
  }
}

function formatUnion(parts: string[]): string {
  const unique = [...new Set(parts.filter((p) => p.length > 0))];
  if (unique.length === 0) return "unknown";
  if (unique.includes("unknown")) return "unknown";
  return unique.join(" | ");
}

function wrapIfUnion(ts: string): string {
  return ts.includes(" | ") || ts.includes(" & ") ? `(${ts})` : ts;
}

export function schemaToTs(
  raw: unknown,
  root: unknown,
  indent = 0,
  seenRefs = new Set<string>(),
): string {
  if (raw === true) return "unknown";
  if (raw === false) return "never";
  if (!raw || typeof raw !== "object") return "unknown";

  const schema = raw as JsonSchema;
  if (typeof schema.$ref === "string") {
    if (seenRefs.has(schema.$ref)) {
      return "unknown";
    }
    const target = resolvePointer(root, schema.$ref);
    const nextSeen = new Set(seenRefs);
    nextSeen.add(schema.$ref);
    return schemaToTs(target, root, indent, nextSeen);
  }

  if ("const" in schema && schema.const !== undefined) {
    return JSON.stringify(schema.const);
  }

  if (Array.isArray(schema.enum)) {
    if (schema.enum.length === 0) return "never";
    return formatUnion(schema.enum.map((v) => JSON.stringify(v)));
  }

  if (Array.isArray(schema.oneOf)) {
    return formatUnion(schema.oneOf.map((sub) => schemaToTs(sub, root, indent, seenRefs)));
  }

  if (Array.isArray(schema.anyOf)) {
    return formatUnion(schema.anyOf.map((sub) => schemaToTs(sub, root, indent, seenRefs)));
  }

  if (Array.isArray(schema.allOf)) {
    const parts = schema.allOf
      .map((sub) => schemaToTs(sub, root, indent, seenRefs))
      .filter((t) => t !== "unknown");
    if (parts.length === 0) return "unknown";
    return parts.map(wrapIfUnion).join(" & ");
  }

  const types = Array.isArray(schema.type)
    ? schema.type
    : typeof schema.type === "string"
      ? [schema.type]
      : null;

  const hasObjectShape =
    Boolean(schema.properties) ||
    schema.additionalProperties !== undefined ||
    (types?.includes("object") ?? false);

  const hasArrayShape =
    schema.items !== undefined || (types?.includes("array") ?? false);

  if (types && types.length > 1) {
    return formatUnion(
      types.map((t) => {
        if (t === "object" && hasObjectShape) {
          return objectSchemaToTs(schema, root, indent, seenRefs);
        }
        if (t === "array" && hasArrayShape) {
          return arraySchemaToTs(schema, root, indent, seenRefs);
        }
        return primitiveType(t);
      }),
    );
  }

  if (hasObjectShape && (!types || types.includes("object"))) {
    return objectSchemaToTs(schema, root, indent, seenRefs);
  }

  if (hasArrayShape && (!types || types.includes("array"))) {
    return arraySchemaToTs(schema, root, indent, seenRefs);
  }

  if (types && types.length === 1) {
    return primitiveType(types[0]!);
  }

  return "unknown";
}

function arraySchemaToTs(
  schema: JsonSchema,
  root: unknown,
  indent: number,
  seenRefs: Set<string>,
): string {
  if (schema.items === undefined || schema.items === true) {
    return "unknown[]";
  }
  if (schema.items === false) {
    return "never[]";
  }
  const elem = schemaToTs(schema.items, root, indent, seenRefs);
  return `Array<${elem}>`;
}

function objectSchemaToTs(
  schema: JsonSchema,
  root: unknown,
  indent: number,
  seenRefs: Set<string>,
): string {
  const props = schema.properties;
  const req = new Set(Array.isArray(schema.required) ? schema.required : []);
  const pad = "  ".repeat(indent + 1);
  const closePad = "  ".repeat(indent);

  const propEntries = props ? Object.entries(props) : [];
  if (propEntries.length === 0) {
    if (schema.additionalProperties === true || schema.additionalProperties === undefined) {
      return "Record<string, unknown>";
    }
    if (schema.additionalProperties === false) {
      return "Record<string, never>";
    }
    const valTs = schemaToTs(schema.additionalProperties, root, indent, seenRefs);
    return `Record<string, ${valTs}>`;
  }

  const lines: string[] = [];
  for (const [key, propSchema] of propEntries) {
    const optional = req.has(key) ? "" : "?";
    const tsType = schemaToTs(propSchema, root, indent + 1, seenRefs);
    lines.push(`${pad}${formatKey(key)}${optional}: ${tsType};`);
  }

  if (schema.additionalProperties === true) {
    lines.push(`${pad}[key: string]: unknown;`);
  } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
    const addTs = schemaToTs(schema.additionalProperties, root, indent + 1, seenRefs);
    lines.push(`${pad}[key: string]: ${addTs};`);
  }

  return `{\n${lines.join("\n")}\n${closePad}}`;
}

const NAMED_SCHEMA_POINTERS: Array<{ name: string; pointer: string }> = [
  { name: "RequestId", pointer: "#/envelope/$defs/RequestId" },
  { name: "RpcError", pointer: "#/envelope/$defs/RpcError" },
  { name: "ClientCapabilities", pointer: "#/methods/initialize/params/$defs/ClientCapabilities" },
  { name: "InitializeParams", pointer: "#/methods/initialize/params" },
  { name: "ServerInfo", pointer: "#/methods/initialize/result/$defs/ServerInfo" },
  { name: "SchemaInitializeResult", pointer: "#/methods/initialize/result" },
  { name: "SessionSummary", pointer: "#/methods/session.list/result/properties/data/items" },
  { name: "SessionCloseParams", pointer: "#/methods/session.close/params" },
  { name: "SessionCloseResult", pointer: "#/methods/session.close/result" },
  { name: "SubagentSummary", pointer: "#/methods/subagent.list/result/properties/data/items" },
  { name: "SubagentWaitResult", pointer: "#/methods/subagent.wait/result" },
  { name: "FsListEntry", pointer: "#/methods/fs.list/result/properties/data/items" },
  {
    name: "ModelParameterOption",
    pointer:
      "#/methods/llm.list_models/result/properties/data/items/properties/parameters/items/properties/options/items",
  },
  { name: "ModelInfo", pointer: "#/methods/llm.list_models/result/properties/data/items" },
  { name: "UsageTotals", pointer: "#/methods/usage.get/result/properties/totals" },
  {
    name: "RateLimitWindow",
    pointer: "#/methods/usage.get/result/properties/rate_limits/additionalProperties/properties/primary",
  },
  { name: "UsageSnapshot", pointer: "#/methods/usage.get/result" },
  { name: "CommandInfo", pointer: "#/methods/commands.list/result/properties/data/items" },
  { name: "StatusSnapshot", pointer: "#/methods/status.get/result" },
  { name: "ApprovalDecision", pointer: "#/callbacks/approval.request/result/$defs/ApprovalDecision" },
  { name: "PermissionProfile", pointer: "#/callbacks/approval.request/params/$defs/PermissionProfile" },
  { name: "ApprovalOrigin", pointer: "#/callbacks/approval.request/params/$defs/ApprovalOrigin" },
  { name: "ApprovalRequestParams", pointer: "#/callbacks/approval.request/params" },
  { name: "ApprovalRequestResult", pointer: "#/callbacks/approval.request/result" },
  { name: "McpElicitationParams", pointer: "#/callbacks/mcp.elicitation/params" },
  { name: "UiConfirmParams", pointer: "#/callbacks/ui.confirm/params" },
  { name: "UiInputParams", pointer: "#/callbacks/ui.input/params" },
  { name: "UiEditorParams", pointer: "#/callbacks/ui.editor/params" },
  { name: "UiSelectItem", pointer: "#/callbacks/ui.select/params/$defs/UiSelectItem" },
  { name: "UiSelectTab", pointer: "#/callbacks/ui.select/params/$defs/UiSelectTab" },
  { name: "UiSelectKey", pointer: "#/callbacks/ui.select/params/$defs/UiSelectKey" },
  { name: "UiSelectParams", pointer: "#/callbacks/ui.select/params" },
  { name: "UiSelectResult", pointer: "#/callbacks/ui.select/result" },
  { name: "UiSelectUpdateParams", pointer: "#/notifications/ui~1select-updated" },
  { name: "UiSelectCloseParams", pointer: "#/notifications/ui~1select-closed" },
  { name: "UiWidgetParams", pointer: "#/notifications/ui.widget" },
  { name: "UiStatusParams", pointer: "#/notifications/ui.status" },
  { name: "UiOverlayParams", pointer: "#/notifications/ui.overlay" },
  { name: "UiCloseOverlayParams", pointer: "#/methods/ui.close_overlay/params" },
  { name: "UiCloseOverlayResult", pointer: "#/methods/ui.close_overlay/result" },
  { name: "UiComponentUpdateParams", pointer: "#/notifications/ui~1component-updated" },
  { name: "UiSetEditorParams", pointer: "#/notifications/ui.set_editor" },
  { name: "UiEditorHintParams", pointer: "#/notifications/ui.editor_hint" },
  { name: "UiEditorConfigParams", pointer: "#/notifications/ui.editor_config" },
  { name: "UiEditorAttachment", pointer: "#/notifications/ui.editor_state/$defs/UiEditorAttachment" },
  { name: "UiEditorStateParams", pointer: "#/notifications/ui.editor_state" },
  { name: "UiWorkingSnapshot", pointer: "#/methods/ui.attach/result/$defs/UiWorkingSnapshot" },
  { name: "UiShellSnapshot", pointer: "#/methods/ui.attach/result/$defs/UiShellSnapshot" },
  { name: "UiViewport", pointer: "#/methods/ui.attach/params/$defs/UiViewport" },
  { name: "UiAttachResult", pointer: "#/methods/ui.attach/result" },
  { name: "UiResponderChangedParams", pointer: "#/notifications/ui.responder_changed" },
  { name: "UiNotifyParams", pointer: "#/notifications/ui.notify" },
  { name: "KeymapActionInfo", pointer: "#/methods/ui.get_keymap/result/properties/actions/items" },
  { name: "KeymapBindingInfo", pointer: "#/methods/ui.get_keymap/result/properties/bindings/items" },
  { name: "KeymapSnapshot", pointer: "#/methods/ui.get_keymap/result" },
  { name: "MarkdownPresenterInfo", pointer: "#/methods/ui.list_markdown_presenters/result/properties/data/items" },
  { name: "MarkdownPresentationSnapshot", pointer: "#/methods/ui.render_markdown/result" },
  { name: "UiQuestionOption", pointer: "#/callbacks/ui.questions/params/$defs/UiQuestionOption" },
  { name: "UiQuestionItem", pointer: "#/callbacks/ui.questions/params/$defs/UiQuestionItem" },
  { name: "UiQuestionsParams", pointer: "#/callbacks/ui.questions/params" },
  { name: "UiQuestionAnswer", pointer: "#/callbacks/ui.questions/result/$defs/UiQuestionAnswer" },
  { name: "UiQuestionsResult", pointer: "#/callbacks/ui.questions/result" },
  { name: "PermissionPresetEntry", pointer: "#/methods/permissions.list/result/properties/data/items" },
  { name: "PermissionStateSnapshot", pointer: "#/methods/permissions.get/result" },
  { name: "PluginPackageProvides", pointer: "#/methods/plugins.list/result/properties/data/items/properties/manifest/properties/provides" },
  { name: "PluginPackageManifest", pointer: "#/methods/plugins.list/result/properties/data/items/properties/manifest" },
  { name: "PluginPackageStatus", pointer: "#/methods/plugins.list/result/properties/data/items" },
  { name: "PluginDirEntry", pointer: "#/methods/plugins.list/result/properties/dirs/items" },
  { name: "PluginDiagnostic", pointer: "#/methods/plugins.list/result/properties/diagnostics/items" },
  { name: "PluginsListResult", pointer: "#/methods/plugins.list/result" },
  { name: "PluginUpdateCheck", pointer: "#/methods/plugins.check/result/properties/data/items" },
  { name: "PluginsActionResult", pointer: "#/methods/plugins.update/result" },
  { name: "McpServerStatus", pointer: "#/methods/mcp.list_servers/result/properties/data/items" },
  { name: "McpListServersResult", pointer: "#/methods/mcp.list_servers/result" },
  { name: "McpToolInfo", pointer: "#/methods/mcp.list_tools/result/properties/data/items" },
  { name: "OptionSource", pointer: "#/methods/config.describe/result/$defs/OptionSource" },
  { name: "OptionDescriptor", pointer: "#/methods/config.describe/result/$defs/OptionDescriptor" },
  { name: "ConfigDescribeResult", pointer: "#/methods/config.describe/result" },
  {
    name: "ContentHashStatus",
    pointer: "#/methods/webserver.list_assets/result/properties/data/items/properties/content_hash_status",
  },
  {
    name: "ProvenanceStatus",
    pointer: "#/methods/webserver.list_assets/result/properties/data/items/properties/provenance_status",
  },
  { name: "WebAssetInfo", pointer: "#/methods/webserver.list_assets/result/properties/data/items" },
  {
    name: "WebProvenanceInfo",
    pointer: "#/methods/webserver.list_panels/result/properties/data/items/properties/provenance",
  },
  {
    name: "PanelServiceRequirement",
    pointer: "#/methods/webserver.list_panels/result/properties/data/items/properties/requires_services/items",
  },
  { name: "PanelScope", pointer: "#/methods/webserver.list_panels/result/properties/data/items/properties/scope" },
  { name: "PanelView", pointer: "#/methods/webserver.list_panels/result/properties/data/items" },
  { name: "PanelSnapshot", pointer: "#/methods/webserver.list_panels/result" },
  { name: "ServiceMethodDescriptor", pointer: "#/methods/services.list/result/$defs/MethodInfo" },
  { name: "ServiceCatalogEntry", pointer: "#/methods/services.list/result/$defs/ServiceInfo" },
  { name: "ServicesListResult", pointer: "#/methods/services.list/result" },
  { name: "SnapshotNotification", pointer: "#/notifications/snapshot" },
  { name: "AgentEventEnvelope", pointer: "#/notifications/event" },
];

export function generateRpcTypesFromSchema(schemaObj: Record<string, unknown>): string {
  const protocolVersion =
    typeof schemaObj.protocol_version === "string" ? schemaObj.protocol_version : "unknown";
  const lines: string[] = [
    "// AUTO-GENERATED from app/src/rpc/schema.json (`mare rpc schema`).",
    "// Do NOT edit manually — run `bun run gen:rpc-types` after updating schema.json.",
    "",
    `export const GENERATED_PROTOCOL_VERSION = ${JSON.stringify(protocolVersion)} as const;`,
    "",
  ];

  for (const { name, pointer } of NAMED_SCHEMA_POINTERS) {
    const target = resolvePointer(schemaObj, pointer);
    const ts = schemaToTs(target, schemaObj, 0);
    lines.push(`export type ${name} = ${ts};`);
    lines.push("");
  }

  const methods = (schemaObj.methods ?? {}) as Record<string, { params?: unknown; result?: unknown }>;
  lines.push("export interface RpcMethods {");
  for (const methodName of Object.keys(methods).sort()) {
    const entry = methods[methodName]!;
    const paramsTs = entry.params !== undefined ? schemaToTs(entry.params, schemaObj, 1) : "unknown";
    const resultTs = entry.result !== undefined ? schemaToTs(entry.result, schemaObj, 1) : "unknown";
    lines.push(`  ${formatKey(methodName)}: {`);
    lines.push(`    params: ${paramsTs};`);
    lines.push(`    result: ${resultTs};`);
    lines.push(`  };`);
  }
  lines.push("}");
  lines.push("");

  const callbacks = (schemaObj.callbacks ?? {}) as Record<string, { params?: unknown; result?: unknown }>;
  lines.push("export interface RpcCallbacks {");
  for (const cbName of Object.keys(callbacks).sort()) {
    const entry = callbacks[cbName]!;
    const paramsTs = entry.params !== undefined ? schemaToTs(entry.params, schemaObj, 1) : "unknown";
    const resultTs = entry.result !== undefined ? schemaToTs(entry.result, schemaObj, 1) : "unknown";
    lines.push(`  ${formatKey(cbName)}: {`);
    lines.push(`    params: ${paramsTs};`);
    lines.push(`    result: ${resultTs};`);
    lines.push(`  };`);
  }
  lines.push("}");
  lines.push("");

  const notifications = (schemaObj.notifications ?? {}) as Record<string, unknown>;
  lines.push("export interface RpcNotifications {");
  for (const notifName of Object.keys(notifications).sort()) {
    const ts = schemaToTs(notifications[notifName], schemaObj, 1);
    lines.push(`  ${formatKey(notifName)}: ${ts};`);
  }
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}

export function normalizeSchemaJson(schemaObj: Record<string, unknown>): string {
  return JSON.stringify(schemaObj, null, 2) + "\n";
}

export function fetchSchemaFromMare(mareBin = process.env.MARE_BIN || "mare"): Record<string, unknown> {
  const res = Bun.spawnSync([mareBin, "rpc", "schema"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(`mare rpc schema failed (${res.exitCode}): ${res.stderr.toString()}`);
  }
  return JSON.parse(res.stdout.toString()) as Record<string, unknown>;
}

export function verifyAgainstMare(
  mareBin = process.env.MARE_BIN || "mare",
  schemaPath = SCHEMA_PATH,
  generatedPath = GENERATED_PATH,
): { protocolVersion: unknown; methodCount: number } {
  const liveSchemaObj = fetchSchemaFromMare(mareBin);
  const committedSchemaObj = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, unknown>;
  if (normalizeSchemaJson(liveSchemaObj) !== normalizeSchemaJson(committedSchemaObj)) {
    throw new Error(
      `[gen-rpc-types] Live mare schema drift detected against ${schemaPath}; run 'MARE_BIN=${mareBin} bun run scripts/gen-rpc-types.ts --from-mare' to update.`,
    );
  }

  const expectedGenerated = generateRpcTypesFromSchema(committedSchemaObj);
  const actualGenerated = readFileSync(generatedPath, "utf8");
  if (actualGenerated !== expectedGenerated) {
    throw new Error(
      `[gen-rpc-types] Drift detected in ${generatedPath}; run 'bun run gen:rpc-types' to regenerate.`,
    );
  }

  return {
    protocolVersion: committedSchemaObj.protocol_version,
    methodCount: Object.keys((committedSchemaObj.methods as object) ?? {}).length,
  };
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--verify-against-mare")) {
    try {
      const info = verifyAgainstMare();
      console.log(
        `[gen-rpc-types] verified live mare schema + ${NAMED_SCHEMA_POINTERS.length} named types and ${info.methodCount} RPC methods (protocol ${info.protocolVersion})`,
      );
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    process.exit(0);
  }

  if (args.has("--from-mare")) {
    const parsed = fetchSchemaFromMare();
    writeFileSync(SCHEMA_PATH, normalizeSchemaJson(parsed), "utf8");
  }

  const schemaObj = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as Record<string, unknown>;
  const generated = generateRpcTypesFromSchema(schemaObj);

  if (args.has("--verify")) {
    const actual = readFileSync(GENERATED_PATH, "utf8");
    if (actual !== generated) {
      console.error(
        `[gen-rpc-types] Drift detected in ${GENERATED_PATH}; run 'bun run gen:rpc-types' to regenerate.`,
      );
      process.exit(1);
    }
    console.log(
      `[gen-rpc-types] verified ${NAMED_SCHEMA_POINTERS.length} named types and ${Object.keys((schemaObj.methods as object) ?? {}).length} RPC methods (protocol ${schemaObj.protocol_version})`,
    );
  } else {
    writeFileSync(GENERATED_PATH, generated, "utf8");
    console.log(
      `[gen-rpc-types] generated ${GENERATED_PATH} (${NAMED_SCHEMA_POINTERS.length} named types, ${Object.keys((schemaObj.methods as object) ?? {}).length} methods)`,
    );
  }
}
