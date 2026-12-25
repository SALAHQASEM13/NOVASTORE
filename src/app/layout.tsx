import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NOVA STORE | تسوّق بأسلوبك الخاص",
  description: "متجر NOVA متعدد البائعين — تجربة تسوق عربية محلية.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
