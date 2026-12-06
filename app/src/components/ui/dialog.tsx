import { Dialog } from "@kobalte/core/dialog";
import { createEffect, type JSX } from "solid-js";
import { cn } from "../../lib/utils";

export interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role?: "dialog" | "alertdialog";
  contentClass?: string;
  overlayClass?: string;
  dataComponent?: string;
  /** Allow an elevated ApprovalCard to stay interactive without dismissing this dialog (used by RPC InteractionDialog). */
  allowApprovalCoexistence?: boolean;
  /** Layer priority: "top" renders above elevated approval dock; "default" sits below it. */
  layer?: "top" | "default";
  onOpenAutoFocus?: (e: Event) => void;
  onCloseAutoFocus?: (e: Event) => void;
  onKeyDown?: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent>;
  children: JSX.Element;
}

function isApprovalTarget(target: EventTarget | null): boolean {
  return Boolean(target instanceof Element && target.closest('[data-component="approval-card"]'));
}

export function AppDialog(props: AppDialogProps) {
  let restoreFocusEl: HTMLElement | null = null;
  let wasOpen = false;

  createEffect(() => {
    const isOpen = props.open;
    if (isOpen && !wasOpen && typeof document !== "undefined") {
      const active = document.activeElement;
      restoreFocusEl =
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        !active.closest("[data-closed]")
          ? active
          : null;
    } else if (!isOpen && wasOpen && !props.onCloseAutoFocus && typeof document !== "undefined") {
      const target = restoreFocusEl;
      if (
        target &&
        target.isConnected &&
        !target.closest("[data-closed]") &&
        !target.closest("[inert]")
      ) {
        queueMicrotask(() => {
          const cur = document.activeElement;
          if (
            !props.open &&
            target.isConnected &&
            (!cur || cur === document.body || Boolean(cur.closest("[data-closed]")))
          ) {
            target.focus();
          }
        });
      }
    }
    wasOpen = isOpen;
  });

  const isTopLayer = () => (props.layer ?? "top") === "top";
  const allowCoexist = (target: EventTarget | null) =>
    Boolean(props.allowApprovalCoexistence) && isApprovalTarget(target);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          class={cn("dialog-overlay", isTopLayer() && "dialog-layer-top", props.overlayClass)}
        />
        <div class={cn("dialog-positioner", isTopLayer() && "dialog-layer-top")}>
          <Dialog.Content
            role={props.role}
            class={cn("dialog-content", props.contentClass)}
            data-component={props.dataComponent}
            data-dialog-layer={isTopLayer() ? "top" : "default"}
            aria-modal="true"
            onOpenAutoFocus={props.onOpenAutoFocus}
            onCloseAutoFocus={(e) => {
              if (props.open) {
                e.preventDefault();
                return;
              }
              props.onCloseAutoFocus?.(e);
              const target = restoreFocusEl;
              restoreFocusEl = null;
              if (
                !e.defaultPrevented &&
                target &&
                target.isConnected &&
                !target.closest("[data-closed]") &&
                !target.closest("[inert]")
              ) {
                e.preventDefault();
                queueMicrotask(() => {
                  if (
                    !props.open &&
                    target.isConnected &&
                    !target.closest("[data-closed]") &&
                    !target.closest("[inert]")
                  ) {
                    target.focus();
                  }
                });
              }
            }}
            onEscapeKeyDown={(e) => {
              if (e.defaultPrevented || allowCoexist(e.target)) {
                e.preventDefault();
              }
            }}
            onPointerDownOutside={(e) => {
              if (allowCoexist(e.target)) e.preventDefault();
            }}
            onFocusOutside={(e) => {
              if (allowCoexist(e.target)) e.preventDefault();
            }}
            onInteractOutside={(e) => {
              if (allowCoexist(e.target)) e.preventDefault();
            }}
            onKeyDown={props.onKeyDown}
          >
            {props.children}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

export function AppDialogHeader(props: { class?: string; children: JSX.Element }) {
  return <div class={cn("dialog-header", props.class)}>{props.children}</div>;
}

export function AppDialogTitle(props: { class?: string; children: JSX.Element }) {
  return <Dialog.Title class={cn("dialog-title", props.class)}>{props.children}</Dialog.Title>;
}

export function AppDialogDescription(props: { class?: string; children: JSX.Element }) {
  return (
    <Dialog.Description class={cn("text-[13.5px] text-muted-foreground", props.class)}>
      {props.children}
    </Dialog.Description>
  );
}

export function AppDialogBody(props: {
  class?: string;
  onKeyDown?: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent>;
  children: JSX.Element;
}) {
  return (
    <div class={cn("dialog-body", props.class)} onKeyDown={props.onKeyDown}>
      {props.children}
    </div>
  );
}

export function AppDialogFooter(props: { class?: string; children: JSX.Element }) {
  return <div class={cn("dialog-footer", props.class)}>{props.children}</div>;
}
