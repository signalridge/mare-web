import { Collapsible } from "@kobalte/core/collapsible";
import type { JSX } from "solid-js";
import { cn, runViewTransition } from "../../lib/utils";

export interface AppCollapsibleProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  useViewTransition?: boolean;
  class?: string;
  dataComponent?: string;
  children: JSX.Element;
}

export function AppCollapsible(props: AppCollapsibleProps) {
  const handleChange = (next: boolean) => {
    if (props.useViewTransition) {
      runViewTransition(() => props.onOpenChange(next));
      return;
    }
    props.onOpenChange(next);
  };

  return (
    <Collapsible
      open={props.open}
      onOpenChange={handleChange}
      class={cn("collapsible-card", props.class)}
      data-component={props.dataComponent}
    >
      {props.children}
    </Collapsible>
  );
}

export const AppCollapsibleTrigger = Collapsible.Trigger;
export const AppCollapsibleContent = Collapsible.Content;
