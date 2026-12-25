/** Headers for the pages themselves. Used by the Node.js server and written into the Vercel configuration. */
export function pageHeaders(supabaseUrl: string | null): Record<string, string> {
  return {
    'Content-Security-Policy': [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
      `connect-src 'self' ${supabaseUrl ?? 'https://*.supabase.co'}`, "manifest-src 'self'", "worker-src 'self'",
      "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=31536000',
  }
}
