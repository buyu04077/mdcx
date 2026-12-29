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
  light: {
    bg: "#f3f5f9",
    sidebar: "#ffffff",
    surface: "#ffffff",
    surfaceSubtle: "#f1f5f9",
    consoleBg: "#f8fafc",
    hover: "rgba(37, 99, 235, 0.05)",
    active: "#eff6ff",
    border: "rgba(15, 23, 42, 0.075)",
    borderStrong: "rgba(15, 23, 42, 0.16)",
    text: "#0f172a",
    textSecondary: "#475569",
    textMuted: "#94a3b8",
    accent: "#2563eb",
    accentFg: "#ffffff",
    ok: "#059669",
    warn: "#d97706",
    err: "#e11d48",
    cardShadow: "0 1px 2px rgba(15, 23, 42, 0.04), 0 6px 18px rgba(15, 23, 42, 0.035)",
  },
  dark: {
    bg: "#0b0f17",
    sidebar: "#101622",
    surface: "#141b29",
    surfaceSubtle: "#1c2536",
    consoleBg: "#090d14",
    hover: "rgba(59, 130, 246, 0.09)",
    active: "rgba(59, 130, 246, 0.16)",
    border: "rgba(148, 163, 184, 0.12)",
    borderStrong: "rgba(148, 163, 184, 0.24)",
    text: "#f1f5f9",
    textSecondary: "#94a3b8",
    textMuted: "#64748b",
    accent: "#3b82f6",
    accentFg: "#ffffff",
    ok: "#10b981",
    warn: "#f59e0b",
    err: "#f43f5e",
    cardShadow: "0 2px 10px rgba(0, 0, 0, 0.28)",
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
    return "light";
  });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : false,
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
        borderRadius: 12,
      },
      typography: {
        fontFamily:
          'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
        fontSize: 13,
        h4: { fontSize: "1.25rem", fontWeight: 700, letterSpacing: "-0.02em" },
        h5: { fontSize: "1.08rem", fontWeight: 700, letterSpacing: "-0.015em" },
        h6: { fontSize: "0.95rem", fontWeight: 700, letterSpacing: "-0.01em" },
        subtitle1: { fontSize: "0.9rem", fontWeight: 600 },
        subtitle2: { fontSize: "0.825rem", fontWeight: 600 },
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
              width: "5px",
              height: "5px",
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
              borderRadius: 18,
              boxShadow: t.cardShadow,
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
              borderRadius: 18,
              boxShadow: t.cardShadow,
            },
          },
        },
        MuiAppBar: {
          defaultProps: { elevation: 0 },
          styleOverrides: {
            root: {
              backgroundImage: "none",
              backgroundColor: t.surface,
              color: t.text,
              borderBottom: `1px solid ${t.border}`,
              borderTop: "none",
              borderLeft: "none",
              borderRight: "none",
              borderRadius: 0,
              boxShadow: "none",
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
              boxShadow: "none",
            },
          },
        },
        MuiButton: {
          defaultProps: { disableElevation: true },
          styleOverrides: {
            root: {
              textTransform: "none",
              fontWeight: 600,
              fontSize: "0.8125rem",
              borderRadius: 12,
              padding: "6px 14px",
              transition: "background-color 0.15s ease, border-color 0.15s ease, transform 0.1s ease, opacity 0.15s ease",
            },
            sizeSmall: {
              padding: "4px 11px",
              fontSize: "0.75rem",
            },
            containedPrimary: {
              backgroundColor: t.accent,
              color: t.accentFg,
              "&:hover": {
                backgroundColor: t.accent,
                opacity: 0.9,
              },
            },
            outlined: {
              borderColor: t.borderStrong,
              color: t.text,
              "&:hover": {
                borderColor: t.accent,
                backgroundColor: t.hover,
              },
            },
            text: {
              color: t.textSecondary,
              "&:hover": {
                backgroundColor: t.hover,
                color: t.accent,
              },
            },
          },
        },
        MuiIconButton: {
          styleOverrides: {
            root: {
              borderRadius: 10,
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
              borderRadius: 12,
              backgroundColor: t.surfaceSubtle,
              fontSize: "0.82rem",
              "& .MuiOutlinedInput-notchedOutline": {
                borderColor: t.border,
              },
              "&:hover .MuiOutlinedInput-notchedOutline": {
                borderColor: t.borderStrong,
              },
              "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
                borderColor: t.accent,
                borderWidth: "1.5px",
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
                color: t.accent,
              },
            },
          },
        },
        MuiChip: {
          styleOverrides: {
            root: {
              borderRadius: 999,
              fontSize: "0.75rem",
              height: 26,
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
              fontWeight: 600,
              fontSize: "0.75rem",
              backgroundColor: t.surface,
            },
          },
        },
        MuiListItemButton: {
          styleOverrides: {
            root: {
              borderRadius: 12,
              "&.Mui-selected": {
                backgroundColor: t.active,
                color: t.accent,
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
              backgroundColor: t.surface,
              border: `1px solid ${t.border}`,
              borderRadius: 20,
              boxShadow: "0 24px 64px rgba(15, 23, 42, 0.25)",
            },
          },
        },
        MuiMenu: {
          styleOverrides: {
            paper: {
              backgroundImage: "none",
              backgroundColor: t.surface,
              border: `1px solid ${t.border}`,
              borderRadius: 14,
              boxShadow: "0 14px 36px rgba(15, 23, 42, 0.16)",
            },
          },
        },
        MuiTooltip: {
          styleOverrides: {
            tooltip: {
              backgroundColor: resolvedMode === "dark" ? "#1e293b" : "#0f172a",
              color: "#f8fafc",
              fontSize: "0.75rem",
              borderRadius: 8,
              padding: "5px 10px",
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
