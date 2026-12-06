import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { Inter, Noto_Sans_Arabic } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { ThemeProvider } from "@/hooks/use-theme";
import { ThemedToaster } from "@/components/themed-toaster";
import {
  DEFAULT_MODE,
  DEFAULT_THEME,
  MODE_STORAGE_KEY,
  MODES,
  STORAGE_KEY,
  THEME_IDS,
} from "@/lib/themes";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

// Conversations are mostly Arabic while the UI stays in English. Inter
// has no Arabic glyphs, so Arabic text used to fall back to whatever the
// OS had (often a cramped Naskh). Noto Sans Arabic draws its Arabic at
// the same optical size as Inter's Latin (IBM Plex Sans Arabic, tried
// first, rendered noticeably smaller) with open, even strokes that stay
// legible at chat sizes. Only the `arabic` subset is loaded: its
// unicode-range covers the Arabic block, so Latin text keeps rendering
// in Inter.
const notoArabic = Noto_Sans_Arabic({
  variable: "--font-arabic",
  subsets: ["arabic"],
});

/**
 * The page font stack, exposed as --font-stack (see --font-sans in
 * globals.css). Each next/font family is "'Face', 'Face Fallback'", and
 * the generated fallback faces are local(Arial) with NO unicode-range.
 * Chaining the two variables as-is put "Inter Fallback" ahead of the
 * Arabic face — Windows Arial has Arabic glyphs, so it claimed every
 * Arabic character and Noto Sans Arabic never rendered (chats showed
 * thin, size-adjusted Arial). Both real faces therefore go first, then
 * the metric-matched fallbacks. (`adjustFontFallback: false` would drop
 * the fallback, but Turbopack still emits it.)
 */
function fontStack(...fonts: { style: { fontFamily: string } }[]) {
  const families = fonts.map((f) =>
    f.style.fontFamily.split(",").map((name) => name.trim()),
  );
  const faces = families.map(([face]) => face);
  const fallbacks = families.flatMap(([, ...rest]) => rest);
  return [...faces, ...fallbacks].join(", ");
}
const FONT_STACK = fontStack(inter, notoArabic);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Metadata");
  return {
    ...metadata,
    description: t("description"),
  };
}

// Absolute base for the OG image / icon URLs that link previews fetch
// (WhatsApp invite links). Without it Next.js falls back to the Vercel
// production domain, which is right on Vercel but not when self-hosted.
function siteUrl(): URL | undefined {
  const raw = process.env.NEXT_PUBLIC_SITE_URL;
  if (!raw) return undefined;
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: {
    default: "Elaine Books",
    template: "%s — Elaine Books",
  },
  robots: {
    index: false,
    follow: false,
  },
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
};

export const viewport: Viewport = {
  themeColor: "#283353",
  colorScheme: "dark light",
};

// Inline boot script — runs before React hydrates so the user's
// chosen accent (data-theme) AND mode (data-mode) are on the <html>
// element before first paint. Without this every page load flashes
// the server-rendered defaults for a frame before the React tree
// mounts and applies the picked values.
//
// Kept dependency-free (no imports, no JSX) — must be a string the
// browser can run as a single <script>. Knowledge of valid ids is
// sourced from the THEME_IDS / MODES constants so adding one doesn't
// silently break the boot path.
const THEME_BOOT_SCRIPT = `
(function(){
  var d = document.documentElement;
  try {
    var THEME_KEY = ${JSON.stringify(STORAGE_KEY)};
    var THEME_DEFAULT = ${JSON.stringify(DEFAULT_THEME)};
    var THEMES = ${JSON.stringify(THEME_IDS)};
    var savedTheme = localStorage.getItem(THEME_KEY);
    d.dataset.theme = THEMES.indexOf(savedTheme) !== -1 ? savedTheme : THEME_DEFAULT;

    var MODE_KEY = ${JSON.stringify(MODE_STORAGE_KEY)};
    var MODE_DEFAULT = ${JSON.stringify(DEFAULT_MODE)};
    var MODES = ${JSON.stringify(MODES)};
    var savedMode = localStorage.getItem(MODE_KEY);
    d.dataset.mode = MODES.indexOf(savedMode) !== -1 ? savedMode : MODE_DEFAULT;
  } catch (_e) {
    d.dataset.theme = ${JSON.stringify(DEFAULT_THEME)};
    d.dataset.mode = ${JSON.stringify(DEFAULT_MODE)};
  }
})();
`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const messages = await getMessages();

  return (
    <html
      lang={locale}
      data-theme={DEFAULT_THEME}
      data-mode={DEFAULT_MODE}
      className={`${inter.variable} ${notoArabic.variable} h-full antialiased`}
      style={{ "--font-stack": FONT_STACK } as React.CSSProperties}
      // The `theme-boot` script below rewrites `data-theme` and
      // `data-mode` on <html> from localStorage before React hydrates,
      // so for any non-default choice the client DOM intentionally
      // differs from the server-rendered defaults. suppressHydration-
      // Warning silences the expected mismatch — it only applies to
      // this element's own attributes, so genuine mismatches in
      // children still surface.
      suppressHydrationWarning
    >
      <head>
        <Script
          id="theme-boot"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }}
        />
      </head>
      <body className="min-h-full bg-background text-foreground font-sans">
        <NextIntlClientProvider messages={messages} locale={locale}>
          <ThemeProvider>
            {children}
            <ThemedToaster />
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
