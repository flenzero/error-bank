import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "小群错题",
  description: "内部使用的移动端错题库。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
