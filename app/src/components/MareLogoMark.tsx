import type { JSX } from "solid-js";

export interface MareLogoMarkProps {
  size?: number;
  class?: string;
}

/**
 * Bespoke architectural geometric emblem for mare:
 * a crisp maritime horizon prism and twin tide arcs on a 24x24 grid.
 */
export function MareLogoMark(props: MareLogoMarkProps): JSX.Element {
  const size = () => props.size ?? 18;
  return (
    <svg
      width={size()}
      height={size()}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      class={props.class}
      aria-hidden="true"
    >
      <rect
        x="2.25"
        y="2.25"
        width="19.5"
        height="19.5"
        rx="5"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-opacity="0.32"
      />
      <path
        d="M5.5 14.5C7.4 11.7 9.6 10.5 12 10.5C14.4 10.5 16.6 11.7 18.5 14.5"
        stroke="currentColor"
        stroke-width="1.85"
        stroke-linecap="round"
      />
      <path
        d="M6.5 17.5C8.3 15.8 10.1 15.1 12 15.1C13.9 15.1 15.7 15.8 17.5 17.5"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-opacity="0.72"
      />
      <path
        d="M12 5.25L14.3 8.25H9.7L12 5.25Z"
        fill="currentColor"
      />
    </svg>
  );
}
