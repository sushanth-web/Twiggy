import app from '../apps/api/src/index.js';

type AppRequest = Parameters<typeof app>[0];
type AppResponse = Parameters<typeof app>[1];

export default function handler(req: AppRequest, res: AppResponse): void {
  const routeUrl = new URL(req.url, 'https://vercel.invalid');
  const originalPath = routeUrl.searchParams.get('__twiggy_route');
  if (originalPath) {
    routeUrl.searchParams.delete('__twiggy_route');
    req.url = `${originalPath}${routeUrl.search}`;
  }
  app(req, res);
}
