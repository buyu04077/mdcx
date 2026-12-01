import { createTheme, ThemeProvider as MuiThemeProvider } from "@mui/material/styles";
import { createContext, type ReactNode, useEffect, useMemo, useState } from "react";

type ThemeMode = "light" | "dark" | "system";

interface ThemeContextType {
  mode: ThemeMode;
  resolvedMode: "light" | "dark";
  setMode: (mode: ThemeMode) => void;
}

export const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const OBSIDIAN_TOKENS = {
  dark: {
    bg: "#09090b",
    sidebar: "#0c0c0f",
    surface: "#111114",
    surfaceSubtle: "#18181c",
    consoleBg: "#070709",
    hover: "rgba(255, 255, 255, 0.04)",
    active: "rgba(255, 255, 255, 0.08)",
    border: "rgba(255, 255, 255, 0.08)",
    borderStrong: "rgba(255, 255, 255, 0.16)",
    text: "#f4f4f5",
    textSecondary: "#a1a1aa",
    textMuted: "#71717a",
    accent: "#fafafa",
    accentFg: "#09090b",
    ok: "#10b981",
    warn: "#f59e0b",
    err: "#f43f5e",
  },
  light: {
    bg: "#ffffff",
    sidebar: "#fafafa",
    surface: "#ffffff",
    surfaceSubtle: "#f4f4f5",
    consoleBg: "#fafafa",
    hover: "rgba(9, 9, 11, 0.035)",
    active: "rgba(9, 9, 11, 0.065)",
    border: "rgba(9, 9, 11, 0.09)",
    borderStrong: "rgba(9, 9, 11, 0.18)",
    text: "#09090b",
    textSecondary: "#52525b",
    textMuted: "#71717a",
    accent: "#18181b",
    accentFg: "#ffffff",
    ok: "#059669",
    warn: "#d97706",
    err: "#e11d48",
  },
} as const;

export const ThemeProvider = ({ children }: { children: ReactNode }) => {
  const [mode, setMode] = useState<ThemeMode>(() => {
    if (typeof window !== "undefined") {
      const storedMode = localStorage.getItem("themeMode");
      if (storedMode === "system" || storedMode === "light" || storedMode === "dark") {
        return storedMode;
      }
    }
    return "dark";
  });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : true,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    localStorage.setItem("themeMode", mode);

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => setSystemPrefersDark(mediaQuery.matches);
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, [mode]);

  const resolvedMode: "light" | "dark" = mode === "system" ? (systemPrefersDark ? "dark" : "light") : mode;

  useEffect(() => {
    if (typeof window === "undefined") return;
    document.documentElement.classList.toggle("dark", resolvedMode === "dark");
    document.documentElement.dataset.theme = resolvedMode;
  }, [resolvedMode]);

  const theme = useMemo(() => {
    const t = OBSIDIAN_TOKENS[resolvedMode];

    return createTheme({
      palette: {
        mode: resolvedMode,
        primary: {
          main: t.accent,
          contrastText: t.accentFg,
        },
        secondary: {
          main: t.textSecondary,
        },
        success: { main: t.ok },
        warning: { main: t.warn },
        error: { main: t.err },
        background: {
          default: t.bg,
          paper: t.surface,
        },
        text: {
          primary: t.text,
          secondary: t.textSecondary,
          disabled: t.textMuted,
        },
        divider: t.border,
        action: {
          hover: t.hover,
          selected: t.active,
        },
      },
      shape: {
        borderRadius: 8,
      },
      typography: {
        fontFamily:
          'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
        fontSize: 13,
        h4: { fontSize: "1.25rem", fontWeight: 600, letterSpacing: "-0.02em" },
        h5: { fontSize: "1.05rem", fontWeight: 600, letterSpacing: "-0.015em" },
        h6: { fontSize: "0.925rem", fontWeight: 600, letterSpacing: "-0.01em" },
        subtitle1: { fontSize: "0.875rem", fontWeight: 500 },
        subtitle2: { fontSize: "0.8125rem", fontWeight: 600 },
        body1: { fontSize: "0.875rem", lineHeight: 1.55 },
        body2: { fontSize: "0.8125rem", lineHeight: 1.5 },
        caption: { fontSize: "0.75rem", lineHeight: 1.4 },
      },
      components: {
        MuiCssBaseline: {
          styleOverrides: {
            body: {
              backgroundColor: t.bg,
              color: t.text,
              fontFeatureSettings: '"cv02", "cv03", "cv04", "cv11"',
              WebkitFontSmoothing: "antialiased",
            },
            "*::-webkit-scrollbar": {
              width: "6px",
              height: "6px",
            },
            "*::-webkit-scrollbar-track": {
              background: "transparent",
            },
            "*::-webkit-scrollbar-thumb": {
              background: t.borderStrong,
              borderRadius: "999px",
            },
          },
        },
        MuiPaper: {
          defaultProps: { elevation: 0 },
          styleOverrides: {
            root: {
              backgroundImage: "none",
              backgroundColor: t.surface,
              border: `1px solid ${t.border}`,
              borderRadius: 10,
            },
          },
        },
        MuiCard: {
          defaultProps: { elevation: 0 },
          styleOverrides: {
            root: {
              backgroundImage: "none",
              backgroundColor: t.surface,
              border: `1px solid ${t.border}`,
              borderRadius: 10,
            },
          },
        },
        MuiAppBar: {
          defaultProps: { elevation: 0 },
          styleOverrides: {
            root: {
              backgroundImage: "none",
              backgroundColor: t.bg,
              color: t.text,
              borderBottom: `1px solid ${t.border}`,
              borderTop: "none",
              borderLeft: "none",
              borderRight: "none",
              borderRadius: 0,
            },
          },
        },
        MuiDrawer: {
          styleOverrides: {
            paper: {
              backgroundImage: "none",
              backgroundColor: t.sidebar,
              borderRight: `1px solid ${t.border}`,
              borderTop: "none",
              borderBottom: "none",
              borderLeft: "none",
              borderRadius: 0,
            },
          },
        },
        MuiButton: {
          defaultProps: { disableElevation: true },
          styleOverrides: {
            root: {
              textTransform: "none",
              fontWeight: 500,
              fontSize: "0.8125rem",
              borderRadius: 8,
              padding: "6px 14px",
              transition: "background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease",
            },
            sizeSmall: {
              padding: "4px 10px",
              fontSize: "0.75rem",
            },
            containedPrimary: {
              backgroundColor: t.accent,
              color: t.accentFg,
              "&:hover": {
                backgroundColor: t.accent,
                opacity: 0.88,
              },
            },
            outlined: {
              borderColor: t.border,
              color: t.text,
              "&:hover": {
                borderColor: t.borderStrong,
                backgroundColor: t.surfaceSubtle,
              },
            },
            text: {
              color: t.textSecondary,
              "&:hover": {
                backgroundColor: t.hover,
                color: t.text,
              },
            },
          },
        },
        MuiIconButton: {
          styleOverrides: {
            root: {
              borderRadius: 8,
              color: t.textSecondary,
              "&:hover": {
                backgroundColor: t.hover,
                color: t.text,
              },
            },
          },
        },
        MuiOutlinedInput: {
          styleOverrides: {
            root: {
              borderRadius: 8,
              backgroundColor: t.surfaceSubtle,
              fontSize: "0.8125rem",
              "& .MuiOutlinedInput-notchedOutline": {
                borderColor: t.border,
              },
              "&:hover .MuiOutlinedInput-notchedOutline": {
                borderColor: t.borderStrong,
              },
              "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
                borderColor: t.textSecondary,
                borderWidth: "1px",
              },
            },
          },
        },
        MuiInputLabel: {
          styleOverrides: {
            root: {
              fontSize: "0.8125rem",
              color: t.textMuted,
              "&.Mui-focused": {
                color: t.text,
              },
            },
          },
        },
        MuiChip: {
          styleOverrides: {
            root: {
              borderRadius: 6,
              fontSize: "0.75rem",
              height: 24,
            },
            outlined: {
              borderColor: t.border,
              backgroundColor: t.surfaceSubtle,
            },
          },
        },
        MuiTableCell: {
          styleOverrides: {
            root: {
              borderBottom: `1px solid ${t.border}`,
              fontSize: "0.8125rem",
              padding: "10px 14px",
            },
            head: {
              color: t.textMuted,
              fontWeight: 500,
              fontSize: "0.75rem",
              backgroundColor: t.surface,
            },
          },
        },
        MuiListItemButton: {
          styleOverrides: {
            root: {
              borderRadius: 8,
              "&.Mui-selected": {
                backgroundColor: t.active,
                color: t.text,
                "&:hover": {
                  backgroundColor: t.active,
                },
              },
            },
          },
        },
        MuiDialog: {
          styleOverrides: {
            paper: {
              backgroundImage: "none",
              backgroundColor: t.bg,
              border: `1px solid ${t.borderStrong}`,
              borderRadius: 12,
              boxShadow: "0 24px 64px rgba(0, 0, 0, 0.45)",
            },
          },
        },
        MuiMenu: {
          styleOverrides: {
            paper: {
              backgroundImage: "none",
              backgroundColor: t.surface,
              border: `1px solid ${t.borderStrong}`,
              borderRadius: 10,
              boxShadow: "0 14px 36px rgba(0, 0, 0, 0.45)",
            },
          },
        },
        MuiTooltip: {
          styleOverrides: {
            tooltip: {
              backgroundColor: resolvedMode === "dark" ? "#27272a" : "#18181b",
              color: "#fafafa",
              fontSize: "0.75rem",
              borderRadius: 6,
              padding: "5px 10px",
              border: `1px solid ${t.border}`,
            },
          },
        },
        MuiDivider: {
          styleOverrides: {
            root: {
              borderColor: t.border,
            },
          },
        },
      },
    });
  }, [resolvedMode]);

  return (
    <ThemeContext.Provider value={{ mode, resolvedMode, setMode }}>
      <MuiThemeProvider theme={theme}>{children}</MuiThemeProvider>
    </ThemeContext.Provider>
  );
};
