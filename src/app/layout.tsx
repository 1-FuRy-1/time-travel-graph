import type { Metadata } from "next";
import { Alegreya_Sans, Manrope, STIX_Two_Text } from "next/font/google";
import "katex/dist/katex.min.css";
import { DriveProvider } from "@/lib/drive/context";
import "./globals.css";

const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const stixTwoText = STIX_Two_Text({
  variable: "--font-stix",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
});

const alegreyaSans = Alegreya_Sans({
  variable: "--font-alegreya",
  subsets: ["latin"],
  weight: ["400", "500", "700"],
});

export const metadata: Metadata = {
  title: "Star Atlas — Knowledge Graph from Your Notes",
  description: "Turn lecture PDFs and handwritten notes into a living 3D knowledge map in your own Google Drive.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${manrope.variable} ${stixTwoText.variable} ${alegreyaSans.variable} antialiased`}
    >
      <body className="min-h-screen overflow-x-hidden bg-[#070B16] text-[#E8ECF5]">
        <DriveProvider>{children}</DriveProvider>
      </body>
    </html>
  );
}
