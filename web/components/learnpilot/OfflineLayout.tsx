import "@/app/globals.css";
import { I18nProvider } from "@/i18n/I18nProvider";

export const metadata = {
  title: "LearnPilot · 自主学习",
  icons: { icon: "/brand/favicon-32x32.png" },
};

export default function OfflineLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>
        <I18nProvider language="zh">{children}</I18nProvider>
      </body>
    </html>
  );
}
