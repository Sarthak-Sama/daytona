import type { NextConfig } from 'next';
// Embeddable surfaces must be framable from any origin; nothing here may send X-Frame-Options.
const framable = [{ key: 'Content-Security-Policy', value: 'frame-ancestors *' }];
const config: NextConfig = {
  distDir: process.env.LIVESHOT_DIST_DIR || '.next',
  serverExternalPackages: ['@daytona/sdk', 'playwright'],
  devIndicators: false,
  async headers() {
    return ['/embed/:path*', '/api/sessions/:id/proxy/:path*', '/api/sessions/:id/proxy', '/api/captures/:id/still'].map(source => ({ source, headers: framable }));
  },
};
export default config;
