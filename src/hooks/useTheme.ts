import { type Theme } from "@/contexts/AppContext";

/**
 * Velvet is always dark ("Black Velvet"). The theme is fixed and cannot be changed.
 * @returns The fixed dark theme and a no-op setter kept for API compatibility.
 */
export function useTheme(): { theme: Theme; setTheme: (theme: Theme) => void } {
  return {
    theme: "dark",
    setTheme: () => {
      // Intentionally a no-op: Velvet only ships its dark theme.
    },
  };
}
