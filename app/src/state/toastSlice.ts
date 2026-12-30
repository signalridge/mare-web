import { t, type TranslationKey, type TranslationParams } from "../i18n";
import { nonEmptyStr } from "./storeHelpers";
import {
  COMPACTION_CORE_NOTICE_RE,
  DEFAULT_TOAST_TIMEOUT_MS,
  ERROR_TOAST_TIMEOUT_MS,
  MAX_QUEUED_TOASTS,
  MAX_VISIBLE_TOASTS,
  type StoreContext,
  type ToastI18nPayload,
  type ToastNotice,
} from "./storeTypes";

function toastDelayMs(level: ToastNotice["level"]): number {
  return level === "error" ? ERROR_TOAST_TIMEOUT_MS : DEFAULT_TOAST_TIMEOUT_MS;
}

export function createToastSlice(ctx: StoreContext) {
  const { signals, runtime } = ctx;
  const { toasts, setToasts, setToastOverflowCount } = signals;

  function scheduleToastDismiss(id: number, delayMs: number): void {
    const entry = runtime.toastTimers.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.startedAt = Date.now();
    entry.remainingMs = delayMs;
    entry.timer = setTimeout(() => {
      dismissToast(id);
    }, delayMs);
  }

  function startToastTimer(id: number, level: ToastNotice["level"]): void {
    const delayMs = toastDelayMs(level);
    runtime.toastTimers.set(id, { remainingMs: delayMs, startedAt: Date.now() });
    scheduleToastDismiss(id, delayMs);
  }

  function clearToastTimer(id: number): void {
    const entry = runtime.toastTimers.get(id);
    if (entry?.timer) clearTimeout(entry.timer);
    runtime.toastTimers.delete(id);
  }

  function pushToast(
    text: string,
    level: ToastNotice["level"] = "info",
    opts?: { notifyId?: string | null; i18n?: ToastI18nPayload },
  ): void {
    runtime.toastActivitySeq += 1;
    const notifyId = nonEmptyStr(opts?.notifyId) ?? undefined;
    const i18n = opts?.i18n;
    if (notifyId) {
      const existingVisible = toasts().find((t) => t.notifyId === notifyId);
      if (existingVisible) {
        clearToastTimer(existingVisible.id);
        const newId = runtime.nextToastId++;
        setToasts((prev) =>
          prev.map((t) =>
            t.id === existingVisible.id
              ? { id: newId, notifyId, level, text, ...(i18n ? { i18n } : {}) }
              : t,
          ),
        );
        startToastTimer(newId, level);
        return;
      }
      const queuedIdx = runtime.toastOverflowQueue.findIndex((q) => q.notifyId === notifyId);
      if (queuedIdx >= 0) {
        runtime.toastOverflowQueue[queuedIdx] = { level, text, notifyId, ...(i18n ? { i18n } : {}) };
        return;
      }
    } else {
      const canUpgradeOrDedupe = (existingLevel: ToastNotice["level"]) =>
        existingLevel === level ||
        (level === "error" && (existingLevel === "warning" || existingLevel === "info")) ||
        (existingLevel === "error" && (level === "warning" || level === "info"));

      const dupVisible = toasts().find(
        (t) => !t.notifyId && t.text === text && canUpgradeOrDedupe(t.level),
      );
      if (dupVisible) {
        clearToastTimer(dupVisible.id);
        const newId = runtime.nextToastId++;
        const nextLevel: ToastNotice["level"] =
          dupVisible.level === "error" || level === "error" ? "error" : level;
        const nextCount = dupVisible.level === level ? (dupVisible.count ?? 1) + 1 : dupVisible.count;
        setToasts((prev) =>
          prev.map((t) =>
            t.id === dupVisible.id
              ? {
                  ...t,
                  id: newId,
                  level: nextLevel,
                  ...(i18n ? { i18n } : {}),
                  ...(nextCount ? { count: nextCount } : {}),
                }
              : t,
          ),
        );
        startToastTimer(newId, nextLevel);
        return;
      }
      const dupQueued = runtime.toastOverflowQueue.find(
        (q) => !q.notifyId && q.text === text && canUpgradeOrDedupe(q.level),
      );
      if (dupQueued) {
        if (dupQueued.level === level) {
          dupQueued.count = (dupQueued.count ?? 1) + 1;
        } else if (dupQueued.level !== "error") {
          dupQueued.level = level;
        }
        return;
      }
    }

    const current = toasts();
    if (current.length >= MAX_VISIBLE_TOASTS) {
      let newestNonErrorIdx = -1;
      if (level === "error") {
        for (let i = current.length - 1; i >= 0; i -= 1) {
          if (current[i]!.level !== "error") {
            newestNonErrorIdx = i;
            break;
          }
        }
      }

      if (newestNonErrorIdx < 0) {
        if (runtime.toastOverflowQueue.length < MAX_QUEUED_TOASTS) {
          runtime.toastOverflowQueue.push({
            level,
            text,
            ...(notifyId ? { notifyId } : {}),
            ...(i18n ? { i18n } : {}),
          });
          setToastOverflowCount(runtime.toastOverflowQueue.length);
        }
        return;
      }

      const victim = current[newestNonErrorIdx]!;
      clearToastTimer(victim.id);
      if (runtime.toastOverflowQueue.length < MAX_QUEUED_TOASTS) {
        runtime.toastOverflowQueue.unshift({
          level: victim.level,
          text: victim.text,
          ...(victim.notifyId ? { notifyId: victim.notifyId } : {}),
          ...(victim.i18n ? { i18n: victim.i18n } : {}),
          ...(victim.count ? { count: victim.count } : {}),
        });
        setToastOverflowCount(runtime.toastOverflowQueue.length);
      }
      const newId = runtime.nextToastId++;
      setToasts((prev) => [
        ...prev.filter((t) => t.id !== victim.id),
        { id: newId, ...(notifyId ? { notifyId } : {}), ...(i18n ? { i18n } : {}), level, text },
      ]);
      startToastTimer(newId, level);
      return;
    }

    const id = runtime.nextToastId++;
    setToasts((prev) => [
      ...prev,
      { id, ...(notifyId ? { notifyId } : {}), ...(i18n ? { i18n } : {}), level, text },
    ]);
    startToastTimer(id, level);
  }

  function pushLocalizedToast(
    key: TranslationKey,
    level: ToastNotice["level"] = "info",
    params?: TranslationParams,
    opts?: { notifyId?: string | null },
  ): void {
    pushToast(t(key, params), level, { ...opts, i18n: { key, ...(params ? { params } : {}) } });
  }

  function pauseToast(id: number): void {
    const entry = runtime.toastTimers.get(id);
    if (!entry || !entry.timer) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.remainingMs = Math.max(1000, entry.remainingMs - (Date.now() - entry.startedAt));
  }

  function resumeToast(id: number): void {
    const entry = runtime.toastTimers.get(id);
    if (!entry || entry.timer) return;
    scheduleToastDismiss(id, entry.remainingMs);
  }

  function dismissToast(id: number): void {
    const entry = runtime.toastTimers.get(id);
    if (entry?.timer) clearTimeout(entry.timer);
    runtime.toastTimers.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
    if (runtime.toastOverflowQueue.length > 0 && toasts().length < MAX_VISIBLE_TOASTS) {
      const next = runtime.toastOverflowQueue.shift()!;
      setToastOverflowCount(runtime.toastOverflowQueue.length);
      const nextId = runtime.nextToastId++;
      setToasts((prev) => [
        ...prev,
        {
          id: nextId,
          ...(next.notifyId ? { notifyId: next.notifyId } : {}),
          ...(next.i18n ? { i18n: next.i18n } : {}),
          ...(next.count ? { count: next.count } : {}),
          level: next.level,
          text: next.text,
        },
      ]);
      startToastTimer(nextId, next.level);
    }
  }

  function clearAllToastTimers(): void {
    for (const entry of runtime.toastTimers.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    runtime.toastTimers.clear();
    runtime.toastOverflowQueue.length = 0;
    setToastOverflowCount(0);
    runtime.lastCompactionCoreNoticeAt = 0;
    runtime.lastCompactionFallbackToast = null;
  }

  function dismissQueuedOrVisibleToastByText(text: string): boolean {
    const visible = toasts().find((t) => t.text === text);
    if (visible) {
      clearToastTimer(visible.id);
      setToasts((prev) => prev.filter((t) => t.id !== visible.id));
      return true;
    }
    const qIdx = runtime.toastOverflowQueue.findIndex((q) => q.text === text);
    if (qIdx >= 0) {
      runtime.toastOverflowQueue.splice(qIdx, 1);
      setToastOverflowCount(runtime.toastOverflowQueue.length);
      return true;
    }
    return false;
  }

  function pushNoticeToast(
    text: string,
    level: ToastNotice["level"],
    opts?: { notifyId?: string | null },
  ): void {
    if (COMPACTION_CORE_NOTICE_RE.test(text)) {
      const noticeKind = /^Compaction skipped:/i.test(text) ? "skipped" : "failed";
      const removedFallback =
        runtime.lastCompactionFallbackToast !== null &&
        runtime.lastCompactionFallbackToast.kind === noticeKind &&
        Date.now() - runtime.lastCompactionFallbackToast.at < 2_000 &&
        dismissQueuedOrVisibleToastByText(runtime.lastCompactionFallbackToast.text);
      runtime.lastCompactionFallbackToast = null;
      runtime.lastCompactionCoreNoticeAt = removedFallback ? 0 : Date.now();
    }
    pushToast(text, level, opts);
  }

  return {
    pushToast,
    pushLocalizedToast,
    pauseToast,
    resumeToast,
    dismissToast,
    clearAllToastTimers,
    dismissQueuedOrVisibleToastByText,
    pushNoticeToast,
  };
}
