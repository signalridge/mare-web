import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "solid-js";
import { cn } from "../../lib/utils";

export interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role?: "dialog" | "alertdialog";
  contentClass?: string;
  overlayClass?: string;
  dataComponent?: string;
  onOpenAutoFocus?: (e: Event) => void;
  onCloseAutoFocus?: (e: Event) => void;
  onKeyDown?: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent>;
  children: JSX.Element;
}

function isApprovalTarget(target: EventTarget | null): boolean {
  return Boolean(target instanceof Element && target.closest('[data-component="approval-card"]'));
}

export function AppDialog(props: AppDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay class={cn("dialog-overlay", props.overlayClass)} />
        <div class="dialog-positioner">
          <Dialog.Content
            role={props.role}
            class={cn("dialog-content", props.contentClass)}
            data-component={props.dataComponent}
            aria-modal="true"
            onOpenAutoFocus={props.onOpenAutoFocus}
            onCloseAutoFocus={props.onCloseAutoFocus}
            onEscapeKeyDown={(e) => {
              if (e.defaultPrevented || isApprovalTarget(e.target)) {
                e.preventDefault();
              }
            }}
            onPointerDownOutside={(e) => {
              if (isApprovalTarget(e.target)) e.preventDefault();
            }}
            onFocusOutside={(e) => {
              if (isApprovalTarget(e.target)) e.preventDefault();
            }}
            onInteractOutside={(e) => {
              if (isApprovalTarget(e.target)) e.preventDefault();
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
