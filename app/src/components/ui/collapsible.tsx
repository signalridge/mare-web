import { Collapsible } from "@kobalte/core/collapsible";
import type { JSX } from "solid-js";
import { cn } from "../../lib/utils";

export interface AppCollapsibleProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  variant?: "card" | "inline" | "tool";
  class?: string;
  dataComponent?: string;
  children: JSX.Element;
}

const VARIANT_CLASSES = {
  card: "collapsible-card",
  inline: "reasoning-disclosure",
  tool: "tool-disclosure",
} as const;

export function AppCollapsible(props: AppCollapsibleProps) {
  return (
    <Collapsible
      open={props.open}
      onOpenChange={(next) => props.onOpenChange(next)}
      class={cn(VARIANT_CLASSES[props.variant ?? "card"], props.class)}
      data-component={props.dataComponent}
    >
      {props.children}
    </Collapsible>
  );
}

export const AppCollapsibleTrigger = Collapsible.Trigger;
export const AppCollapsibleContent = Collapsible.Content;
