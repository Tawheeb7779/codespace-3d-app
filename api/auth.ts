import { handleAuth } from '../server/handler.js';

/** Every `/api/auth/*` route. See the rewrite in `vercel.json`. */
export const GET = handleAuth;
export const POST = handleAuth;
