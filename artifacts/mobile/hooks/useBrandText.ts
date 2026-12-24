import { useTheme } from "@/context/ThemeContext";
import { useColors } from "@/hooks/useColors";

/**
 * The colour for text, icons and outlines drawn in an agency's brand colour
 * on the page or a card. Agency colours are dark (police navy, admin slate),
 * so on the dark theme they cannot be read; there the normal text colour is
 * used. Fills such as headers and buttons keep the brand colour itself.
 */
export function useBrandText(brand: string): string {
  const colors = useColors();
  const { isDark } = useTheme();
  return isDark ? colors.text : brand;
}
