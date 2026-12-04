import Link from 'next/link';

export function Brand() {
  return <Link className="brand" href="/" aria-label="Uptime Desk home"><span className="brand-icon" aria-hidden="true">∿</span>Uptime Desk</Link>;
}
