import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "QuickSquareTap — Fastest Finger First",
  description: "A real-time reaction game for you and your friends.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
