import type { Metadata, Viewport } from "next";
import "./globals.css";

/** Link previews (Telegram, WhatsApp, Slack…) need absolute URLs; the site lives on GitHub Pages under /lorgoshock/. */
const SITE_URL = "https://mcsimusic.github.io/lorgoshock/";
const OG_IMAGE = `${SITE_URL}og-image.jpg`;
const DESCRIPTION = "Пошаговая 4X-стратегия в браузере: Лоргошки против Роботов. Turn-based 4X in the browser: Lorgoshki vs Robots.";

export const metadata: Metadata = {
  title: "Lorgoshock: Open to Work",
  description: DESCRIPTION,
  applicationName: "Lorgoshock",
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "Lorgoshock",
    title: "Lorgoshock: Open to Work",
    description: DESCRIPTION,
    locale: "ru_RU",
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: "Lorgoshock: Open to Work — isometric map with a forest, a robot data centre, a lorgo house and geese" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Lorgoshock: Open to Work",
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
  appleWebApp: {
    capable: true,
    title: "Lorgoshock",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#17182b",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
