import type { Metadata } from "next";
import "./globals.css";
import { AppProvider } from "@/components/AppProvider";
import { Nav } from "@/components/Nav";

export const metadata: Metadata = {
  title: "ReconForge",
  description: "Local automated recon orchestrator for Kali Linux",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <AppProvider>
          <Nav />
          <main className="mx-auto max-w-[1600px] px-4 py-5">{children}</main>
        </AppProvider>
      </body>
    </html>
  );
}
