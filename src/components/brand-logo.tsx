import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * The Elaine Books wordmark (Arabic "إيلين" + "Elaine Books" ribbon).
 *
 * Both colour variants are rendered and CSS in globals.css hides the
 * one that doesn't match `html[data-mode]`, so the right logo is on
 * screen at first paint without waiting for React to read the mode.
 * Size it through `className` (e.g. `h-8 w-auto`).
 */
const WIDTH = 5000;
const HEIGHT = 2280;

export function BrandLogo({
  className,
  priority,
}: {
  className?: string;
  priority?: boolean;
}) {
  return (
    <>
      <Image
        src="/brand/elaine-logo-light.svg"
        alt="Elaine Books"
        width={WIDTH}
        height={HEIGHT}
        priority={priority}
        className={cn("brand-logo-on-light w-auto", className)}
      />
      <Image
        src="/brand/elaine-logo-dark.svg"
        alt="Elaine Books"
        width={WIDTH}
        height={HEIGHT}
        priority={priority}
        className={cn("brand-logo-on-dark w-auto", className)}
      />
    </>
  );
}
