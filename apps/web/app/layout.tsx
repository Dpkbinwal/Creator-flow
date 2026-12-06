import type { Metadata } from 'next';
import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import { Inter } from 'next/font/google';
import { themeBootScript } from '../lib/theme';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = { title: 'CreatorFlow AI', description: 'Brief to published short-form video.' };

// Optional UI font (Settings → Appearance → Font); Geist stays the default.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap', preload: false });

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${inter.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body className="min-h-screen bg-bg font-sans text-fg">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
