// ============================================================
// Worker 入口：只做路由分发，业务逻辑都在 handlers.ts。
// v2 安全模型（无账号体系）：
//   - 公开接口仅：GET /（纯提示页）、/d/:token（直链下载）
//   - 所有管理接口进入 handlers.ts 后第一件事是 requireKey 校验请求头
//   - 浏览器直接打开首页看不到任何管理界面、也不知道密钥
//   - 日志不打印请求体、Cookie、Token、密钥等任何敏感信息
// ============================================================

import html from '../public/index.html';
import type { Env } from './types';
import * as h from './handlers';
import { jsonError } from './utils';

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    const method = request.method;

    try {
      // ---- 首页：纯静态提示页，不提供任何管理 UI ----
      if (pathname === '/' && method === 'GET') {
        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }

      // ---- 公开下载直链：/d/<随机Token> ----
      if (pathname.startsWith('/d/') && method === 'GET') {
        const token = pathname.slice(3).replace(/\//g, '');
        if (!token) return jsonError('链接无效', 404);
        return await h.handlePublicDownload(request, env, token);
      }

      // ---- 以下全部需 X-Cloud-Key 请求头校验（handlers 内部逐一 requireKey） ----
      if (pathname === '/api/files' && method === 'GET') return await h.handleListFiles(request, env);
      if (pathname === '/api/folder' && method === 'POST') return await h.handleCreateFolder(request, env);
      if (pathname === '/api/upload/presign' && method === 'POST') return await h.handlePresign(request, env);
      if (pathname === '/api/upload/complete' && method === 'POST') return await h.handleUploadComplete(request, env);
      if (pathname === '/api/file/rename' && method === 'POST') return await h.handleRename(request, env);
      if (pathname === '/api/file/move' && method === 'POST') return await h.handleMove(request, env);
      if (pathname === '/api/file/delete' && method === 'POST') return await h.handleDelete(request, env);
      if (pathname === '/api/file/download' && method === 'GET') return await h.handleAdminDownload(request, env);
      if (pathname === '/api/link/create' && method === 'POST') return await h.handleCreateLink(request, env);
      if (pathname === '/api/links' && method === 'GET') return await h.handleListLinks(request, env);
      if (pathname === '/api/link/revoke' && method === 'POST') return await h.handleRevokeLink(request, env);

      if (pathname.startsWith('/api/link/') && method === 'DELETE') {
        return await h.handleDeleteLink(request, env, pathname.slice('/api/link/'.length));
      }

      return jsonError('接口不存在', 404);
    } catch (_e) {
      // 只记录"发生了错误"，绝不输出请求体、Token 或密钥
      console.error('Unhandled server error');
      return jsonError('服务器内部错误', 500);
    }
  },
};
