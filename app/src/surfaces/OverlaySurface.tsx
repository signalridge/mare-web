import { Dialog } from "@kobalte/core/dialog";
import { X } from "lucide-solid";
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import { BidiLabel, NodeView, type WireNode } from "@mare-web/node-renderer";
import { Button } from "../components/ui/button";
import type { KeymapActionInfo, KeymapSnapshot, UiOverlayParams } from "../rpc/types";
import { keyboardEventToMareKey } from "./keymap";

export interface OverlayCloseTarget {
  session_id?: string | null;
  title?: string;
  opening_id?: string | null;
}

export interface OverlaySurfaceProps {
  overlay: UiOverlayParams | null;
  activeSessionId?: string | null;
  widthCols?: number;
  uiResponder?: boolean;
  keymapRevision?: number;
  hasPendingApproval?: boolean;
  onClose: (target?: OverlayCloseTarget) => void;
  onGetKeymap?: (context?: string) => Promise<KeymapSnapshot | null>;
  onCallKeymap?: (opts: { context?: string; key?: string; action?: string }) => Promise<boolean>;
}

export function OverlaySurface(props: OverlaySurfaceProps) {
  const active = () =>
    props.overlay && props.overlay.open && props.overlay.node != null ? props.overlay : null;
  const isOpen = createMemo(() => Boolean(active()));
  const [keymap, setKeymap] = createSignal<KeymapSnapshot | null>(null);
  const [bodyScrollable, setBodyScrollable] = createSignal(false);
  const titleId = createUniqueId();
  let panelRef: HTMLDivElement | undefined;
  let bodyRef: HTMLDivElement | undefined;
  let prevPendingApproval = Boolean(props.hasPendingApproval);

  const syncBodyScrollable = () => {
    const el = bodyRef;
    if (!el || !el.isConnected) {
      setBodyScrollable(false);
      return;
    }
    setBodyScrollable(el.scrollHeight > el.clientHeight + 1);
  };

  createEffect(() => {
    void active();
    queueMicrotask(syncBodyScrollable);
    if (typeof window !== "undefined") {
      window.addEventListener("resize", syncBodyScrollable);
      onCleanup(() => window.removeEventListener("resize", syncBodyScrollable));
    }
    if (typeof ResizeObserver === "undefined" || !bodyRef) return;
    const ro = new ResizeObserver(syncBodyScrollable);
    ro.observe(bodyRef);
    onCleanup(() => ro.disconnect());
  });

  const isApprovalEventTarget = (target: EventTarget | null): boolean =>
    Boolean(target instanceof Element && target.closest('[data-component="approval-card"]'));

  const hasTopLayerDialog = (): boolean =>
    typeof document !== "undefined" &&
    Boolean(
      document.querySelector(
        '[role="dialog"]:not([data-component="overlay-surface"]):not([data-closed]), [role="alertdialog"]:not([data-closed])',
      ),
    );

  const [topDialogPresent, setTopDialogPresent] = createSignal(hasTopLayerDialog());

  onMount(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const syncTopDialog = () => setTopDialogPresent(hasTopLayerDialog());
    syncTopDialog();
    const observer = new MutationObserver(syncTopDialog);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "data-closed", "data-component"],
    });
    onCleanup(() => observer.disconnect());
  });

  // Kobalte's layerStack orders by mount sequence rather than CSS z-index.
  // If a higher modal dialog is already open when ui.overlay activates, defer
  // mounting Kobalte <Dialog> until the higher dialog closes so it stays topmost
  // for pointer events and Escape handling.
  let prevActive = false;
  let latchedDefer = false;
  const deferKobalte = createMemo(() => {
    const isActive = Boolean(active());
    const topOpen = topDialogPresent() || hasTopLayerDialog();
    if (!isActive) {
      prevActive = false;
      latchedDefer = false;
      return false;
    }
    if (!prevActive) {
      prevActive = true;
      latchedDefer = topOpen;
    } else if (latchedDefer && !topOpen) {
      latchedDefer = false;
    }
    return latchedDefer;
  });

  createEffect(() => {
    const pending = Boolean(props.hasPendingApproval);
    const ov = active();
    if (prevPendingApproval && !pending && ov) {
      queueMicrotask(() => {
        const hasHigherModal = Array.from(
          document.querySelectorAll(
            '[role="dialog"][aria-modal="true"]:not([data-closed]), [role="alertdialog"][aria-modal="true"]:not([data-closed])',
          ),
        ).some((el) => el !== panelRef);
        if (panelRef && !hasHigherModal && !panelRef.contains(document.activeElement)) {
          panelRef.focus();
        }
      });
    }
    prevPendingApproval = pending;
  });

  createEffect(() => {
    if (!isOpen()) return;
    const previousFocused =
      typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || props.hasPendingApproval || isApprovalEventTarget(e.target)) return;
      if (panelRef && e.target instanceof Node && panelRef.contains(e.target)) return;
      if (hasTopLayerDialog()) return;
      handleKeyDown(e);
    };
    document.addEventListener("keydown", onDocKeyDown);
    onCleanup(() => {
      document.removeEventListener("keydown", onDocKeyDown);
      if (!props.hasPendingApproval && previousFocused && previousFocused.isConnected) {
        queueMicrotask(() => previousFocused.focus());
      }
    });
  });

  createEffect(() => {
    const ov = active();
    void props.keymapRevision;
    if (!ov?.context || !props.onGetKeymap) {
      setKeymap(null);
      return;
    }
    let cancelled = false;
    void props.onGetKeymap(ov.context).then((km) => {
      if (!cancelled) setKeymap(km);
    });
    onCleanup(() => {
      cancelled = true;
    });
  });

  const contextActions = createMemo<KeymapActionInfo[]>(() => {
    const ov = active();
    const km = keymap();
    if (!ov?.context || !km) return [];
    const ctx = ov.context;
    const fromActions = (km.actions ?? []).filter(
      (a) => Array.isArray(a.contexts) && a.contexts.includes(ctx),
    );
    if (fromActions.length > 0) return fromActions;
    const seen = new Set<string>();
    const derived: KeymapActionInfo[] = [];
    for (const b of km.bindings ?? []) {
      if (b.context === ctx && typeof b.action === "string" && b.action && !seen.has(b.action)) {
        seen.add(b.action);
        derived.push({
          name: b.action,
          desc: b.desc,
          keys: b.key ? [b.key] : [],
          contexts: [ctx],
        });
      }
    }
    return derived;
  });

  const requestClose = () => {
    const ov = active();
    if (!ov) return;
    const target: OverlayCloseTarget = {
      session_id: ov.session_id ?? props.activeSessionId,
      title: ov.title,
      opening_id: ov.opening_id,
    };
    const nonEmpty = (v: unknown): string | null =>
      typeof v === "string" && v.trim() ? v.trim() : null;
    const stillMatchesCurrent = () => {
      const cur = active();
      if (!cur) return false;
      const targetSid = nonEmpty(target.session_id);
      const curSid = nonEmpty(cur.session_id ?? props.activeSessionId);
      if (targetSid && curSid && targetSid !== curSid) return false;
      const targetOpeningId = nonEmpty(target.opening_id);
      const curOpeningId = nonEmpty(cur.opening_id);
      if (targetOpeningId && curOpeningId && targetOpeningId !== curOpeningId) return false;
      const targetTitle = nonEmpty(target.title);
      const curTitle = nonEmpty(cur.title);
      if (targetTitle && curTitle && targetTitle !== curTitle) return false;
      return true;
    };
    if (ov.context && props.onCallKeymap && props.uiResponder !== false) {
      void props.onCallKeymap({
        context: ov.context,
        key: "esc",
      }).then(
        (handled) => {
          if (!handled && stillMatchesCurrent()) props.onClose(target);
        },
        () => {
          if (stillMatchesCurrent()) props.onClose(target);
        },
      );
      return;
    }
    props.onClose(target);
  };

  const handleEscape = () => {
    requestClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const ov = active();
    if (
      !ov ||
      e.defaultPrevented ||
      props.hasPendingApproval ||
      isApprovalEventTarget(e.target) ||
      hasTopLayerDialog()
    ) {
      return;
    }
    if (e.key === "Tab") {
      const boundTab = Boolean(
        ov.context &&
          keymap()?.bindings?.some(
            (b) => b.context === ov.context && (b.key === "tab" || b.key === "shift+tab"),
          ),
      );
      if (!boundTab && panelRef) {
        const focusables = Array.from(
          panelRef.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true");
        if (focusables.length > 0) {
          e.preventDefault();
          const curIdx = focusables.indexOf(document.activeElement as HTMLElement);
          const nextIdx = e.shiftKey
            ? curIdx <= 0
              ? focusables.length - 1
              : curIdx - 1
            : curIdx === -1 || curIdx >= focusables.length - 1
              ? 0
              : curIdx + 1;
          focusables[nextIdx]?.focus();
        } else {
          e.preventDefault();
        }
        return;
      }
      return;
    }
    if (
      (e.key === "Enter" || e.key === " ") &&
      e.target instanceof HTMLElement &&
      e.target.closest("button, a, input, select, textarea, [role='button']")
    ) {
      return;
    }
    const key = keyboardEventToMareKey(e);
    if (!key) return;
    if (key === "esc") {
      e.preventDefault();
      e.stopPropagation();
      requestClose();
      return;
    }
    if (ov.context && props.onCallKeymap && props.uiResponder !== false) {
      e.preventDefault();
      e.stopPropagation();
      void props.onCallKeymap({
        context: ov.context,
        key,
      });
      return;
    }
    if (bodyRef && bodyRef.scrollHeight > bodyRef.clientHeight) {
      const pageStep = Math.max(40, bodyRef.clientHeight - 40);
      if (e.key === "PageDown") {
        e.preventDefault();
        bodyRef.scrollTop += pageStep;
      } else if (e.key === "PageUp") {
        e.preventDefault();
        bodyRef.scrollTop -= pageStep;
      } else if (e.key === "Home") {
        e.preventDefault();
        bodyRef.scrollTop = 0;
      } else if (e.key === "End") {
        e.preventDefault();
        bodyRef.scrollTop = bodyRef.scrollHeight;
      }
    }
  };

  const renderPanelContent = (ov: UiOverlayParams, useDialogTitle: boolean) => (
    <>
      <div class="overlay-header">
        {useDialogTitle ? (
          <Dialog.Title id={titleId} class="overlay-title"><BidiLabel text={ov.title || "Overlay"} /></Dialog.Title>
        ) : (
          <h2 id={titleId} class="overlay-title"><BidiLabel text={ov.title || "Overlay"} /></h2>
        )}
        <Button
          variant="ghost"
          size="sm"
          class="btn-icon-sm"
          aria-label="Close overlay"
          onClick={() => requestClose()}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </div>
      <div
        ref={bodyRef}
        class="overlay-body"
        tabIndex={bodyScrollable() ? 0 : undefined}
        role={bodyScrollable() ? "region" : undefined}
        aria-label={bodyScrollable() ? `${ov.title || "Overlay"} content` : undefined}
      >
        <NodeView node={ov.node as WireNode} widthCols={props.widthCols} />
      </div>
      <Show when={contextActions().length > 0}>
        <div class="overlay-actions" data-component="overlay-actions">
          <For each={contextActions()}>
            {(act) => (
              <Button
                size="sm"
                disabled={props.uiResponder === false}
                title={act.desc || act.name}
                onClick={() =>
                  void props.onCallKeymap?.({
                    context: ov.context ?? undefined,
                    action: act.name,
                  })
                }
              >
                <Show when={act.keys && act.keys.length > 0}>
                  <kbd class="overlay-kbd">{act.keys![0]}</kbd>{" "}
                </Show>
                <span>{act.desc || act.name}</span>
              </Button>
            )}
          </For>
        </div>
      </Show>
    </>
  );

  return (
    <>
      <Show when={deferKobalte() ? active() : null}>
        {(ov) => (
          <>
            <div class="overlay-backdrop" style={{ "z-index": "48" }} />
            <div
              class="dialog-positioner"
              style={{ "z-index": "49", "pointer-events": "none" }}
            >
              <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                class="overlay-panel"
                style={{ "pointer-events": "auto" }}
                data-component="overlay-surface"
                onKeyDown={handleKeyDown}
              >
                {renderPanelContent(ov(), false)}
              </div>
            </div>
          </>
        )}
      </Show>
      <Dialog
        open={Boolean(active()) && !deferKobalte()}
        modal={!props.hasPendingApproval}
        onOpenChange={(open) => {
          if (!open && !props.hasPendingApproval && !deferKobalte()) {
            requestClose();
          }
        }}
      >
        <Show when={active() && !deferKobalte() ? active() : null}>
          {(ov) => (
            <>
              <Dialog.Overlay class="overlay-backdrop" style={{ "z-index": "48" }} />
              <div
                class="dialog-positioner"
                style={{ "z-index": "49", "pointer-events": "none" }}
              >
                <Dialog.Content
                  ref={panelRef}
                  class="overlay-panel"
                  style={{ "pointer-events": "auto" }}
                  data-component="overlay-surface"
                  aria-modal={!props.hasPendingApproval ? "true" : undefined}
                  aria-labelledby={titleId}
                  onOpenAutoFocus={(e) => {
                    if (props.hasPendingApproval) {
                      e.preventDefault();
                    }
                  }}
                  onEscapeKeyDown={(e) => {
                    const wasDefaultPrevented = e.defaultPrevented;
                    e.preventDefault();
                    if (
                      !wasDefaultPrevented &&
                      !props.hasPendingApproval &&
                      !isApprovalEventTarget(e.target) &&
                      !hasTopLayerDialog()
                    ) {
                      handleEscape();
                    }
                  }}
                  onPointerDownOutside={(e) => {
                    if (props.hasPendingApproval || isApprovalEventTarget(e.target) || hasTopLayerDialog()) {
                      e.preventDefault();
                    }
                  }}
                  onFocusOutside={(e) => {
                    e.preventDefault();
                  }}
                  onInteractOutside={(e) => {
                    if (
                      props.hasPendingApproval ||
                      isApprovalEventTarget(e.target) ||
                      hasTopLayerDialog() ||
                      e.detail?.originalEvent?.type === "focusin"
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onKeyDown={handleKeyDown}
                >
                  {renderPanelContent(ov(), true)}
                </Dialog.Content>
              </div>
            </>
          )}
        </Show>
      </Dialog>
    </>
  );
}
