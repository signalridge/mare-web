import { splitProps, type JSX } from "solid-js";
import { cn } from "../../lib/utils";

export type ButtonVariant = "default" | "primary" | "danger" | "ghost";
export type ButtonSize = "md" | "sm";

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  default: "",
  primary: "btn-primary",
  danger: "btn-danger",
  ghost: "btn-ghost",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  md: "",
  sm: "btn-sm",
};

export function Button(props: ButtonProps) {
  const [local, rest] = splitProps(props, ["variant", "size", "class", "type", "children"]);
  return (
    <button
      type={local.type ?? "button"}
      class={cn(
        "btn",
        VARIANT_CLASSES[local.variant ?? "default"],
        SIZE_CLASSES[local.size ?? "md"],
        local.class,
      )}
      {...rest}
    >
      {local.children}
    </button>
  );
}
