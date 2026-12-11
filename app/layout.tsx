import type { Metadata } from "next";
import { qalaFaviconUrl } from "@/lib/qala-brand";
import "./globals.css";

export const metadata: Metadata = {
  title: "QALA Atlas — Актау в 3D",
  description: "Актау, Мангистауская область: открытая геомодель города, паспорта объектов, инженерные связи, работы и документы.",
  icons: {
    icon: { url: qalaFaviconUrl, type: "image/svg+xml", sizes: "any" },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <body className="antialiased">{children}</body>
    </html>
  );
}
