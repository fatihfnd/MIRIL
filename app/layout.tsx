import type { Metadata, Viewport } from 'next';
import './globals.css';

export const viewport: Viewport = {
  themeColor: '#020617',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
};

export const metadata: Metadata = {
  title: 'MIRIL',
  description: 'Mırıldanmanı GarageBand ve Suno için temiz melodiye çevir.',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'MIRIL',
  },
  icons: {
    icon: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/icons/icon-192.png`,
    apple: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/icons/icon-192.png`,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="tr" className="bg-slate-950">
      <body className="bg-slate-950 text-slate-100 antialiased overscroll-none">
        {children}
      </body>
    </html>
  );
}
