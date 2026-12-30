import { t } from "../i18n";

export function formatElicitTypeError(label: string, type: string): string {
  return t("dialog.elicitMustBeType", { label, type });
}

export function formatElicitBoundError(
  label: string,
  op: "min" | "gt" | "max" | "lt",
  value: number,
): string {
  switch (op) {
    case "min":
      return t("dialog.elicitMin", { label, value });
    case "gt":
      return t("dialog.elicitGt", { label, value });
    case "max":
      return t("dialog.elicitMax", { label, value });
    case "lt":
      return t("dialog.elicitLt", { label, value });
  }
}

export function formatElicitItemsError(
  label: string,
  bound: "min" | "max",
  count: number,
): string {
  return bound === "min"
    ? t("dialog.elicitMinItems", { label, count })
    : t("dialog.elicitMaxItems", { label, count });
}

export function formatElicitJsonError(
  label: string,
  kind: "json" | "array" | "object",
): string {
  switch (kind) {
    case "json":
      return t("dialog.elicitValidJson", { label });
    case "array":
      return t("dialog.elicitJsonArray", { label });
    case "object":
      return t("dialog.elicitJsonObject", { label });
  }
}

export function formatElicitLengthError(
  label: string,
  bound: "min" | "max",
  count: number,
): string {
  return bound === "min"
    ? t("dialog.elicitMinLength", { label, count })
    : t("dialog.elicitMaxLength", { label, count });
}
