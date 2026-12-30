import { createMemo, untrack, type Accessor } from "solid-js";
import { t, tCount } from "./index";

/**
 * Freeze an `aria-live` announcement text until `semanticKey()` changes so
 * switching the interface language never triggers a spurious re-announcement.
 */
export function createStableAnnouncement(
  semanticKey: Accessor<string>,
  build: () => string,
): Accessor<string> {
  return createMemo(() => {
    semanticKey();
    return untrack(build);
  });
}

export function formatRelativeTime(tsMs?: number): string {
  if (tsMs === undefined || !Number.isFinite(tsMs) || tsMs <= 0) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return t("time.justNow");
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return t("time.minutesAgo", { count: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t("time.hoursAgo", { count: hrs });
  const days = Math.floor(hrs / 24);
  return t("time.daysAgo", { count: days });
}

export function formatShortDuration(startedMs?: number, endedMs?: number): string {
  if (!startedMs || !Number.isFinite(startedMs) || startedMs <= 0) return "";
  const end = endedMs && endedMs >= startedMs ? endedMs : Date.now();
  const diffSec = Math.max(0, Math.round((end - startedMs) / 1000));
  if (diffSec < 60) return t("time.durationSeconds", { count: diffSec });
  const mins = Math.floor(diffSec / 60);
  return t("time.durationMinutes", { count: mins });
}

export function formatResetCountdown(rawEpoch: number | undefined): string | null {
  if (typeof rawEpoch !== "number" || !Number.isFinite(rawEpoch)) return null;
  const ms = rawEpoch > 1e12 ? rawEpoch : rawEpoch * 1000;
  const diffMin = Math.max(0, Math.round((ms - Date.now()) / 60_000));
  if (diffMin < 60) return t("time.resetsInMinutes", { minutes: diffMin });
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hrs < 24) {
    return mins > 0
      ? t("time.resetsInHoursMinutes", { hours: hrs, minutes: mins })
      : t("time.resetsInHours", { hours: hrs });
  }
  const days = Math.floor(hrs / 24);
  return t("time.resetsInDays", { days });
}

export function formatLocalizedWindowLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  let duration: string;
  if (minutes >= 1440) duration = t("time.windowDays", { count: Math.round(minutes / 1440) });
  else if (minutes >= 60) duration = t("time.windowHours", { count: Math.round(minutes / 60) });
  else duration = t("time.windowMinutes", { count: Math.round(minutes) });
  return t("time.windowLabel", { duration });
}

export function formatStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return t("statusLabel.running");
    case "pending":
      return t("statusLabel.pending");
    case "completed":
      return t("statusLabel.completed");
    case "error":
      return t("statusLabel.error");
    case "failed":
      return t("statusLabel.failed");
    case "denied":
      return t("statusLabel.denied");
    case "cancelled":
      return t("statusLabel.cancelled");
    case "interrupted":
      return t("statusLabel.interrupted");
    case "idle":
      return t("statusLabel.idle");
    case "working":
      return t("statusLabel.working");
    case "unknown":
      return t("statusLabel.unknown");
    case "active":
      return t("statusLabel.active");
    case "paused":
      return t("statusLabel.paused");
    case "online":
      return t("statusLabel.online");
    case "live":
      return t("statusLabel.live");
    case "persist-failed":
    case "persist_failed":
      return t("statusLabel.persistFailed");
    case "connected":
      return t("statusLabel.connected");
    case "connecting":
      return t("statusLabel.connecting");
    case "starting":
      return t("statusLabel.starting");
    case "ready":
      return t("statusLabel.ready");
    case "disconnected":
      return t("statusLabel.disconnected");
    default:
      return status;
  }
}

export function formatLocalizedUnavailableDetail(reason: {
  code: string;
  detail: string;
  isDefaultDetail?: boolean;
}): string {
  if (!reason.isDefaultDetail) return reason.detail;
  switch (reason.code) {
    case "service_missing":
      return t("panel.serviceMissing");
    case "method_unavailable":
      return t("panel.methodUnavailable");
    case "capability_missing":
      return t("panel.capabilityMissing");
    case "permission_denied":
      return t("panel.permissionDenied");
    case "assets_missing":
      return t("panel.assetsMissing");
    case "integrity_failed":
      return t("panel.integrityFailed");
    case "reloading":
      return t("panel.reloading");
    case "unavailable":
      return t("panel.defaultUnavailable");
    default:
      return reason.detail;
  }
}

export function formatProvidesCount(
  kind: "tools" | "commands" | "skills" | "hooks" | "themes" | "mcp",
  count: number,
): string {
  switch (kind) {
    case "tools":
      return tCount(count, "mgmt.providesToolsOne", "mgmt.providesToolsOther");
    case "commands":
      return tCount(count, "mgmt.providesCommandsOne", "mgmt.providesCommandsOther");
    case "skills":
      return tCount(count, "mgmt.providesSkillsOne", "mgmt.providesSkillsOther");
    case "hooks":
      return tCount(count, "mgmt.providesHooksOne", "mgmt.providesHooksOther");
    case "themes":
      return tCount(count, "mgmt.providesThemesOne", "mgmt.providesThemesOther");
    case "mcp":
      return t("mgmt.providesMcp", { count });
  }
}
