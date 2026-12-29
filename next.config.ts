import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // imapflow opens raw TCP/TLS sockets: keep it as a normal Node.js dependency.
  serverExternalPackages: ['imapflow'],
  poweredByHeader: false,
};

export default nextConfig;
