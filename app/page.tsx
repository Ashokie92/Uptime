import Link from 'next/link';
import AccessForm from './access-form';
import { Brand } from './brand';

export default function Home() {
  return <><header className="topbar"><div className="shell topbar-inner"><Brand/>
    <Link className="button primary" href="/register">Register</Link>
  </div></header>
    <main className="shell landing">
      <section className="hero" aria-labelledby="hero-title">
        <h1 id="hero-title">Know when your<br className="hero-break"/> website is down.</h1>
        <p>Get an email when an outage starts and when your site recovers. See how each URL performs over time.</p>
        <dl className="hero-facts">
          <div><dt>Check interval</dt><dd>Every 60 seconds</dd></div>
          <div><dt>History</dt><dd>90 days</dd></div>
          <div><dt>Reports</dt><dd>Excel per URL</dd></div>
        </dl>
      </section>
      <AccessForm mode="sign-in"/>
    </main></>;
}
