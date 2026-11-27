// Shared icons used across admin user surfaces.
import type { ReactNode } from "react";

export type Logo = React.FC<{
  className?: string;
  title?: string;
  subtitle?: string;
}>;

export function userRadioIcon(size = 16): ReactNode {
  const icon = Math.round((size + 8) * (20 / 36));
  return (
    <svg
      width={icon}
      height={icon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable={false}
      style={{ width: icon, height: icon }}
    >
      <path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9" />
      <path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5" />
      <circle cx="12" cy="9" r="2" />
      <path d="M16.2 4.8c2 2 2.26 5.39 2.8 6.2" />
      <path d="m16.2 13.2.8 3" />
      <path d="m19.1 12.9.6 1.9" />
      <path d="M12 13v8" />
      <path d="M8 21h8" />
    </svg>
  );
}
