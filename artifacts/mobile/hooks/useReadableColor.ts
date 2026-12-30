import { useColors } from "@/hooks/useColors";
import { readableOn } from "@/utils/contrast";

/**
 * A fixed brand or status colour (e.g. "#0F4C81", "#C0392B") made readable
 * on the current theme's cards and page: unchanged where it already is,
 * lightened on the dark theme where it is not. `min` is 4.5 for text and 3
 * for icons and outlines. Fills under white text keep the colour itself.
 */
export function useReadableColor(color: string, min = 4.5): string {
  const colors = useColors();
  // Checked against both surfaces it is drawn on: cards and the page.
  return readableOn(readableOn(color, colors.card, min), colors.background, min);
}
