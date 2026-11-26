import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "solid-js";
import { cn } from "../../lib/utils";

export interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contentClass?: string;
  overlayClass?: string;
  dataComponent?: string;
  onOpenAutoFocus?: (e: Event) => void;
  onKeyDown?: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent>;
  children: JSX.Element;
}

export function AppDialog(props: AppDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay class={cn("dialog-overlay", props.overlayClass)} />
        <div class="dialog-positioner">
          <Dialog.Content
            class={cn("dialog-content", props.contentClass)}
            data-component={props.dataComponent}
            aria-modal="true"
            onOpenAutoFocus={props.onOpenAutoFocus}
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

export function AppDialogBody(props: { class?: string; children: JSX.Element }) {
  return <div class={cn("dialog-body", props.class)}>{props.children}</div>;
}

export function AppDialogFooter(props: { class?: string; children: JSX.Element }) {
  return <div class={cn("dialog-footer", props.class)}>{props.children}</div>;
}
