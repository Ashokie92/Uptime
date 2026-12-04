import type { Metadata } from 'next';
import './styles.css';

export const metadata: Metadata = {
  title: { default:'Uptime Desk',template:'%s | Uptime Desk' },
  description:'Monitor website uptime, receive outage alerts, and download availability reports.',
};

export default function RootLayout({children}:{children:React.ReactNode}) {
  return <html lang="en"><body>{children}</body></html>;
}
