/* NCT Seoul Map 后端：账号 / 路线集 / 共享 / 编辑记录
 * 运行：node server/server.js   端口默认 8092（同时托管静态站点）
 * 仅用 Node 内置模块（node:http / node:sqlite / node:crypto），无需 npm install
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const SITE = ROOT;
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'nct.sqlite');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL, pass_salt TEXT NOT NULL,
  question TEXT NOT NULL, answer_hash TEXT NOT NULL, answer_salt TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private','public','shared')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS folder_shares (
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (folder_id, user_id)
);
CREATE TABLE IF NOT EXISTS routes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, origin TEXT, stops TEXT NOT NULL, note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS edit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  route_id INTEGER,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL, detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_folders_owner ON folders(owner_id, visibility);
CREATE INDEX IF NOT EXISTS idx_shares_user ON folder_shares(user_id);
CREATE INDEX IF NOT EXISTS idx_routes_folder ON routes(folder_id);
CREATE INDEX IF NOT EXISTS idx_logs_folder ON edit_logs(folder_id, created_at DESC);
CREATE TABLE IF NOT EXISTS place_likes (
  place_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (place_id, user_id)
);
CREATE TABLE IF NOT EXISTS place_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  place_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_place_comments_place ON place_comments(place_id, id DESC);


`);

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.ico':'image/x-icon',
  '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf', '.webp':'image/webp' };

function hash(pw, salt) { return crypto.scryptSync(String(pw), salt, 64).toString('hex'); }
function newSalt() { return crypto.randomBytes(16).toString('hex'); }
function norm(s) { return String(s == null ? '' : s).trim(); }
function normAnswer(s) { return norm(s).toLowerCase().replace(/\s+/g, ' '); }
function nowISO() { return new Date().toISOString(); }
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8', 'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Headers':'Content-Type, Authorization', 'Access-Control-Allow-Methods':'GET,POST,PATCH,DELETE,OPTIONS' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = ''; let big = false;
    req.on('data', c => { d += c; if (d.length > 1e6) { big = true; req.destroy(); } });
    req.on('end', () => { if (big) return resolve(null); try { resolve(d ? JSON.parse(d) : {}); } catch (e) { resolve(null); } });
  });
}
function auth(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const row = db.prepare('SELECT s.expires_at, u.id, u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) { db.prepare('DELETE FROM sessions WHERE token=?').run(token); return null; }
  return { id: row.id, username: row.username, token };
}
function issueToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const exp = new Date(Date.now() + 30*24*3600*1000).toISOString();
  db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)').run(token, userId, exp);
  return token;
}
function canView(f, u) {
  if (f.visibility === 'public') return true;
  if (!u) return false;
  if (f.owner_id === u.id) return true;
  return f.visibility === 'shared' && !!db.prepare('SELECT 1 FROM folder_shares WHERE folder_id=? AND user_id=?').get(f.id, u.id);
}
function canEdit(f, u) {
  if (!u) return false;
  if (f.owner_id === u.id) return true;
  return f.visibility === 'shared' && !!db.prepare('SELECT 1 FROM folder_shares WHERE folder_id=? AND user_id=?').get(f.id, u.id);
}
function log(folderId, routeId, userId, action, detail) {
  db.prepare('INSERT INTO edit_logs(folder_id,route_id,user_id,action,detail) VALUES(?,?,?,?,?)')
    .run(folderId, routeId || null, userId, action, detail ? JSON.stringify(detail) : null);
}
function folderDTO(f, u) {
  const owner = db.prepare('SELECT username FROM users WHERE id=?').get(f.owner_id);
  const shared = db.prepare('SELECT u.id,u.username FROM folder_shares fs JOIN users u ON u.id=fs.user_id WHERE fs.folder_id=? ORDER BY u.username').all(f.id);
  const routeCount = db.prepare('SELECT COUNT(*) n FROM routes WHERE folder_id=?').get(f.id).n;
  return { id:f.id, name:f.name, visibility:f.visibility, ownerId:f.owner_id, owner: owner?owner.username:'',
    isOwner: !!(u && u.id===f.owner_id), canEdit: canEdit(f,u), sharedWith:shared, routeCount,
    createdAt:f.created_at, updatedAt:f.updated_at };
}
function folderFull(id, u) {
  const f = db.prepare('SELECT * FROM folders WHERE id=?').get(id);
  if (!f) return { error:404 };
  if (!canView(f,u)) return { error:403 };
  const out = folderDTO(f,u);
  out.routes = db.prepare('SELECT * FROM routes WHERE folder_id=? ORDER BY updated_at DESC').all(id)
    .map(r => ({ id:r.id, name:r.name, origin:r.origin, stops: JSON.parse(r.stops||'[]'), note:r.note,
                ownerId:r.owner_id, createdAt:r.created_at, updatedAt:r.updated_at }));
  return { folder: out };
}

function socialFor(placeId, me) {
  const likesCount = db.prepare('SELECT COUNT(*) AS n FROM place_likes WHERE place_id=?').get(placeId).n;
  const likedByMe = !!(me && db.prepare('SELECT 1 FROM place_likes WHERE place_id=? AND user_id=?').get(placeId, me.id));
  const comments = db.prepare('SELECT c.id, c.user_id, u.username, c.text, c.created_at FROM place_comments c JOIN users u ON u.id=c.user_id WHERE c.place_id=? ORDER BY c.id DESC LIMIT 200').all(placeId)
    .map(c => ({ id:c.id, author:c.username, username:c.username, text:c.text, createdAt:c.created_at, canDelete:!!(me && me.id===c.user_id) }));
  return { placeId, likesCount, liked:likedByMe, comments, local:false };
}
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  if (req.method === 'OPTIONS') return json(res, 204, {});
  try {
    if (p === '/api/xhs-preview' && req.method === 'GET') {
      const raw = String(u.searchParams.get('url') || '').trim();
      let target;
      try { target = new URL(raw); } catch (e) { return json(res, 400, { error: '小红书链接格式错误' }); }
      const allowed = function (host) { return /(^|\.)xiaohongshu\.com$/i.test(host) || /(^|\.)xhslink\.cn$/i.test(host); };
      if (!/^https?:$/.test(target.protocol) || !allowed(target.hostname)) return json(res, 400, { error: '只允许小红书域名' });
      try {
        const pageRes = await fetch(target.href, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36', 'Accept-Language': 'zh-CN,zh;q=0.9' }, signal: AbortSignal.timeout(20000) });
        if (!pageRes.ok) return json(res, 422, { error: '小红书页面读取失败 ' + pageRes.status });
        const finalUrl = new URL(pageRes.url); if (!allowed(finalUrl.hostname)) return json(res, 400, { error: '跳转到了非小红书域名' });
        const html = await pageRes.text();
        const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
        const imageMetas = Array.from(html.matchAll(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/ig)).map(m => m[1]);
        let image = imageMetas.find(x => /xhscdn\.com/.test(x) && !/picasso-static|fe-platform/.test(x)) || '';
        if (image.startsWith('//')) image = 'https:' + image;
        if (!image) return json(res, 422, { error: '未找到笔记封面图片' });
        const title = titleMatch ? titleMatch[1].replace(/\s+/g,' ').trim() : '小红书笔记';
        return json(res, 200, { title: title, image: image, source: finalUrl.href });
      } catch (e) { return json(res, 502, { error: '小红书读取失败：' + e.message }); }
    }

    /* ---------- 账号 ---------- */
    if (p === '/api/auth/register' && req.method === 'POST') {
      const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
      const username = norm(b.username), password = String(b.password||''), question = norm(b.question), answer = norm(b.answer);
      if (!/^[A-Za-z0-9_.\-\u3400-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u3040-\u30FF]{2,24}$/.test(username)) return json(res,400,{error:'用户名需为 2–24 位中文、字母、数字或 _-. '});
      if (password.length < 8) return json(res,400,{error:'密码至少 8 位'});
      if (password.toLowerCase() === username.toLowerCase()) return json(res,400,{error:'密码不能与用户名相同'});
      if (!question || answer.length < 2) return json(res,400,{error:'请设置找回问题与答案'});
      if (db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username)) return json(res,409,{error:'用户名已存在'});
      const ps = newSalt(), as = newSalt();
      const info = db.prepare('INSERT INTO users(username,pass_hash,pass_salt,question,answer_hash,answer_salt) VALUES(?,?,?,?,?,?)')
        .run(username, hash(password,ps), ps, question, hash(normAnswer(answer),as), as);
      const token = issueToken(info.lastInsertRowid);
      return json(res,201,{ token, user:{ id:Number(info.lastInsertRowid), username } });
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
      const row = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(norm(b.username));
      if (!row || hash(String(b.password||''), row.pass_salt) !== row.pass_hash) return json(res,401,{error:'用户名或密码错误'});
      return json(res,200,{ token: issueToken(row.id), user:{ id:row.id, username:row.username } });
    }
    if (p === '/api/auth/question' && req.method === 'GET') {
      const row = db.prepare('SELECT question FROM users WHERE username=? COLLATE NOCASE').get(norm(u.searchParams.get('username')));
      if (!row) return json(res,404,{error:'用户不存在'});
      return json(res,200,{ question: row.question });
    }
    if (p === '/api/auth/recover' && req.method === 'POST') {
      const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
      const row = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(norm(b.username));
      if (!row) return json(res,404,{error:'用户不存在'});
      if (hash(normAnswer(b.answer), row.answer_salt) !== row.answer_hash) return json(res,403,{error:'找回问题答案不正确'});
      const np = String(b.newPassword||'');
      if (np.length < 8) return json(res,400,{error:'新密码至少 8 位'});
      if (np.toLowerCase() === row.username.toLowerCase()) return json(res,400,{error:'密码不能与用户名相同'});
      const ps = newSalt();
      db.prepare('UPDATE users SET pass_hash=?, pass_salt=? WHERE id=?').run(hash(np,ps), ps, row.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.id);
      return json(res,200,{ ok:true });
    }
    const me = auth(req);
    if (p === '/api/auth/me') {
      if (!me) return json(res,401,{error:'未登录'});
      return json(res,200,{ user:{ id:me.id, username:me.username } });
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      if (me) db.prepare('DELETE FROM sessions WHERE token=?').run(me.token);
      return json(res,200,{ ok:true });
    }

    /* ---------- 我的路线集 ---------- */
    let socialMatch;
    if ((socialMatch = p.match(/^\/api\/places\/([A-Za-z0-9_-]+)\/social$/)) && req.method === 'GET') {
      return json(res,200,socialFor(decodeURIComponent(socialMatch[1]),me));
    }
    if ((socialMatch = p.match(/^\/api\/places\/([A-Za-z0-9_-]+)\/like$/)) && req.method === 'POST') {
      if (!me) return json(res,401,{error:'请先登录后再点赞'});
      const placeId=decodeURIComponent(socialMatch[1]);
      const existing=db.prepare('SELECT 1 FROM place_likes WHERE place_id=? AND user_id=?').get(placeId,me.id);
      if(existing) db.prepare('DELETE FROM place_likes WHERE place_id=? AND user_id=?').run(placeId,me.id);
      else db.prepare('INSERT INTO place_likes(place_id,user_id,created_at) VALUES(?,?,?)').run(placeId,me.id,nowISO());
      return json(res,200,socialFor(placeId,me));
    }
    if ((socialMatch = p.match(/^\/api\/places\/([A-Za-z0-9_-]+)\/comments$/)) && req.method === 'POST') {
      if (!me) return json(res,401,{error:'请先登录后再发表评论'});
      const body=await readBody(req); if(!body) return json(res,400,{error:'请求格式错误'});
      const text=norm(body.text); if(!text) return json(res,400,{error:'评论不能为空'}); if(text.length>500) return json(res,400,{error:'评论不能超过 500 字'});
      const placeId=decodeURIComponent(socialMatch[1]);
      db.prepare('INSERT INTO place_comments(place_id,user_id,text,created_at) VALUES(?,?,?,?)').run(placeId,me.id,text,nowISO());
      return json(res,201,socialFor(placeId,me));
    }
    const commentDeleteMatch=p.match(/^\/api\/comments\/(\d+)$/);
    if(commentDeleteMatch && req.method==='DELETE') {
      if(!me) return json(res,401,{error:'请先登录后再删除评论'});
      const cid=Number(commentDeleteMatch[1]); const row=db.prepare('SELECT * FROM place_comments WHERE id=?').get(cid);
      if(!row) return json(res,404,{error:'评论不存在'}); if(row.user_id!==me.id) return json(res,403,{error:'只能删除自己的评论'});
      db.prepare('DELETE FROM place_comments WHERE id=?').run(cid); return json(res,200,{ok:true});
    }

    if (p === '/api/folders' && req.method === 'GET') {
      if (!me) return json(res,401,{error:'未登录'});
      const own = db.prepare('SELECT * FROM folders WHERE owner_id=? ORDER BY updated_at DESC').all(me.id);
      const shared = db.prepare('SELECT f.* FROM folders f JOIN folder_shares fs ON fs.folder_id=f.id WHERE fs.user_id=? ORDER BY f.updated_at DESC').all(me.id);
      return json(res,200,{ folders: own.concat(shared).map(f=>folderDTO(f,me)) });
    }
    if (p === '/api/folders' && req.method === 'POST') {
      if (!me) return json(res,401,{error:'未登录'});
      const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
      const name = norm(b.name);
      const vis = ['private','public','shared'].includes(b.visibility) ? b.visibility : 'private';
      if (!name) return json(res,400,{error:'请填写路线集名称'});
      const info = db.prepare('INSERT INTO folders(owner_id,name,visibility) VALUES(?,?,?)').run(me.id,name,vis);
      log(info.lastInsertRowid,null,me.id,'create_folder',{name,visibility:vis});
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(info.lastInsertRowid);
      return json(res,201,{ folder: folderDTO(f,me) });
    }
    if (p === '/api/public/folders' && req.method === 'GET') {
      const q = norm(u.searchParams.get('q')).toLowerCase();
      const rows = db.prepare("SELECT f.*, u.username owner FROM folders f JOIN users u ON u.id=f.owner_id WHERE f.visibility='public' ORDER BY f.updated_at DESC").all();
      const list = rows.filter(f => !q || f.name.toLowerCase().includes(q) || f.owner.toLowerCase().includes(q))
        .map(f => ({ id:f.id, name:f.name, owner:f.owner, routeCount: db.prepare('SELECT COUNT(*) n FROM routes WHERE folder_id=?').get(f.id).n, updatedAt:f.updated_at }));
      return json(res,200,{ folders:list });
    }
    let m;
    if ((m = p.match(/^\/api\/folders\/(\d+)$/))) {
      const id = Number(m[1]);
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(id);
      if (!f) return json(res,404,{error:'路线集不存在'});
      if (req.method === 'GET') {
        const full = folderFull(id, me);
        if (full.error) return json(res,full.error,{error: full.error===403?'无权查看（私密路线集）':'不存在'});
        return json(res,200,full);
      }
      if (req.method === 'PATCH') {
        if (!me) return json(res,401,{error:'未登录'});
        if (f.owner_id !== me.id) return json(res,403,{error:'只有创建者可修改路线集（公开路线集他人只读）'});
        const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
        const name = b.name != null ? norm(b.name) : f.name;
        const vis = ['private','public','shared'].includes(b.visibility) ? b.visibility : f.visibility;
        if (!name) return json(res,400,{error:'名称不能为空'});
        db.prepare('UPDATE folders SET name=?, visibility=?, updated_at=? WHERE id=?').run(name, vis, nowISO(), id);
        log(id,null,me.id,'update_folder',{from:{name:f.name,visibility:f.visibility},to:{name,visibility:vis}});
        return json(res,200,folderFull(id,me));
      }
      if (req.method === 'DELETE') {
        if (!me) return json(res,401,{error:'未登录'});
        if (f.owner_id !== me.id) return json(res,403,{error:'只有创建者可删除路线集'});
        db.prepare('DELETE FROM folders WHERE id=?').run(id);
        return json(res,200,{ ok:true });
      }
    }
    if ((m = p.match(/^\/api\/folders\/(\d+)\/share$/)) && req.method === 'POST') {
      if (!me) return json(res,401,{error:'未登录'});
      const id = Number(m[1]);
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(id);
      if (!f) return json(res,404,{error:'路线集不存在'});
      if (f.owner_id !== me.id) return json(res,403,{error:'只有创建者可添加共享成员'});
      if (f.visibility !== 'shared') return json(res,400,{error:'请先将路线集设为共享'});
      const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
      const target = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(norm(b.username));
      if (!target) return json(res,404,{error:'该用户不存在'});
      if (target.id === me.id) return json(res,400,{error:'无需共享给自己'});
      db.prepare('INSERT OR IGNORE INTO folder_shares(folder_id,user_id) VALUES(?,?)').run(id,target.id);
      log(id,null,me.id,'share_add',{username:target.username});
      return json(res,200,folderFull(id,me));
    }
    if ((m = p.match(/^\/api\/folders\/(\d+)\/share\/(\d+)$/)) && req.method === 'DELETE') {
      if (!me) return json(res,401,{error:'未登录'});
      const id = Number(m[1]), uid = Number(m[2]);
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(id);
      if (!f) return json(res,404,{error:'路线集不存在'});
      if (f.owner_id !== me.id) return json(res,403,{error:'只有创建者可移除共享成员'});
      db.prepare('DELETE FROM folder_shares WHERE folder_id=? AND user_id=?').run(id,uid);
      log(id,null,me.id,'share_remove',{userId:uid});
      return json(res,200,folderFull(id,me));
    }
    if ((m = p.match(/^\/api\/folders\/(\d+)\/logs$/)) && req.method === 'GET') {
      if (!me) return json(res,401,{error:'未登录'});
      const id = Number(m[1]);
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(id);
      if (!f) return json(res,404,{error:'路线集不存在'});
      const part = f.owner_id === me.id || !!db.prepare('SELECT 1 FROM folder_shares WHERE folder_id=? AND user_id=?').get(id,me.id);
      if (!part) return json(res,403,{error:'仅创建者与共享成员可查看编辑记录'});
      const logs = db.prepare('SELECT l.*, u.username FROM edit_logs l JOIN users u ON u.id=l.user_id WHERE l.folder_id=? ORDER BY l.created_at DESC, l.id DESC LIMIT 200').all(id)
        .map(l => ({ id:l.id, routeId:l.route_id, action:l.action, detail: l.detail?JSON.parse(l.detail):null, username:l.username, createdAt:l.created_at }));
      return json(res,200,{ logs });
    }
    if ((m = p.match(/^\/api\/folders\/(\d+)\/routes$/))) {
      const id = Number(m[1]);
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(id);
      if (!f) return json(res,404,{error:'路线集不存在'});
      if (req.method === 'POST') {
        if (!canEdit(f,me)) return json(res,403,{error:'无权在该路线集保存路线'});
        const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
        const name = norm(b.name), stops = Array.isArray(b.stops) ? b.stops.map(String) : [];
        if (!name) return json(res,400,{error:'请给路线命名'});
        const info = db.prepare('INSERT INTO routes(folder_id,owner_id,name,origin,stops,note) VALUES(?,?,?,?,?,?)')
          .run(id,me.id,name,norm(b.origin),JSON.stringify(stops),norm(b.note));
        db.prepare('UPDATE folders SET updated_at=? WHERE id=?').run(nowISO(),id);
        log(id,info.lastInsertRowid,me.id,'create_route',{name,stops});
        return json(res,201,folderFull(id,me));
      }
      if (req.method === 'GET') {
        const full = folderFull(id,me);
        if (full.error) return json(res,full.error,{error:'无权查看'});
        return json(res,200,full);
      }
    }
    if ((m = p.match(/^\/api\/routes\/(\d+)$/))) {
      const rid = Number(m[1]);
      const r = db.prepare('SELECT * FROM routes WHERE id=?').get(rid);
      if (!r) return json(res,404,{error:'路线不存在'});
      const f = db.prepare('SELECT * FROM folders WHERE id=?').get(r.folder_id);
      if (req.method === 'PATCH') {
        if (!canEdit(f,me)) return json(res,403,{error:'无权修改该路线'});
        const b = await readBody(req); if (!b) return json(res,400,{error:'请求格式错误'});
        const name = b.name != null ? norm(b.name) : r.name;
        const origin = b.origin != null ? norm(b.origin) : r.origin;
        const stops = Array.isArray(b.stops) ? b.stops.map(String) : JSON.parse(r.stops||'[]');
        const note = b.note != null ? norm(b.note) : r.note;
        if (!name) return json(res,400,{error:'名称不能为空'});
        db.prepare('UPDATE routes SET name=?,origin=?,stops=?,note=?,updated_at=? WHERE id=?').run(name,origin,JSON.stringify(stops),note,nowISO(),rid);
        db.prepare('UPDATE folders SET updated_at=? WHERE id=?').run(nowISO(),f.id);
        log(f.id,rid,me.id,'update_route',{name,stops});
        return json(res,200,folderFull(f.id,me));
      }
      if (req.method === 'DELETE') {
        if (!canEdit(f,me)) return json(res,403,{error:'无权删除该路线'});
        db.prepare('DELETE FROM routes WHERE id=?').run(rid);
        log(f.id,rid,me.id,'delete_route',{name:r.name});
        return json(res,200,{ ok:true });
      }
    }

    /* ---------- 静态站点 ---------- */
    if (p.startsWith('/api/')) return json(res,404,{error:'接口不存在'});
    let rel = decodeURIComponent(p); if (rel === '/') rel = '/index.html';
    const file = path.resolve(SITE, '.' + rel);
    if (!file.startsWith(SITE + path.sep) && file !== SITE) { res.writeHead(403); return res.end('403'); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('404 Not Found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control':'no-store' });
      res.end(data);
    });
  } catch (e) {
    console.error('[api error]', e);
    json(res,500,{ error:'服务器内部错误：' + (e && e.message ? e.message : e) });
  }
});


const PORT = Number(process.env.PORT || 8092);
server.listen(PORT, '0.0.0.0', () => console.log('NCT Seoul Map server: http://0.0.0.0:' + PORT));




