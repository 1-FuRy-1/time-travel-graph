import type { Metadata } from "next";
import { Alegreya_Sans, STIX_Two_Text } from "next/font/google";
import "katex/dist/katex.min.css";
import { DriveProvider } from "@/lib/drive/context";
import "./globals.css";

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
  title: "Star Atlas — Time-Travel Knowledge Graph",
  description: "3D inverted-cone prerequisite tower and constrained explanation reader.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${stixTwoText.variable} ${alegreyaSans.variable} h-full antialiased`}
    >
      <body className="h-full overflow-hidden bg-[#070B16] text-[#E8ECF5]">
        <DriveProvider>{children}</DriveProvider>
      </body>
    </html>
  );
}
