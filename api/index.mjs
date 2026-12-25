import app from '../apps/api/dist/index.js';

export default function handler(req, res) {
  const routeUrl = new URL(req.url || '/', 'https://vercel.invalid');
  const originalPath = routeUrl.searchParams.get('__twiggy_route');
  if (originalPath) {
    routeUrl.searchParams.delete('__twiggy_route');
    req.url = `${originalPath}${routeUrl.search}`;
  }
  app(req, res);
}
