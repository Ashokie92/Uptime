import type { NextConfig } from 'next';
import { assertSafeStartup } from './src/config';

assertSafeStartup();

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    const script = process.env.NODE_ENV === 'development' ? "'unsafe-inline' 'unsafe-eval'" : "'unsafe-inline'";
    const hsts = process.env.APP_ORIGIN?.startsWith('https://') ? [{ key:'Strict-Transport-Security',value:'max-age=31536000' }] : [];
    return [{ source:'/:path*', headers:[
      { key:'X-Content-Type-Options',value:'nosniff' },
      { key:'X-Frame-Options',value:'DENY' },
      { key:'Referrer-Policy',value:'no-referrer' },
      { key:'Permissions-Policy',value:'geolocation=(), microphone=(), camera=()' },
      { key:'Content-Security-Policy',value:`default-src 'none'; script-src 'self' ${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` },
      ...hsts,
    ] }];
  },
};

export default config;
