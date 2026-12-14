'use strict';

const { readFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { USERS, PRIMARY_APPROVER, BACKUP_CANDIDATES, applicationTerm,
  makeCode, licenseText, licenseFileName } = require('../domain.js');
const { buildNotificationCard } = require('./notifications.cjs');

const projectRoot = resolve(__dirname, '..');
const address = process.env.APP_HOST || '127.0.0.1';
const port = Number(process.env.APP_PORT || 8787);
const sessionCookie = 'license_test_session';
const sessionLifetime = 8 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' };
const accounts = new Map([
  ['lin', process.env.TEST_PASSWORD_LIN],
  [PRIMARY_APPROVER, process.env.TEST_PASSWORD_CHEN],
  ['xu', process.env.TEST_PASSWORD_XU],
  ['gu', process.env.TEST_PASSWORD_GU],
]);

for (const [account, password] of accounts) {
  if (!password || password.length < 12) throw new Error(`Missing generated test password for ${account}.`);
  accounts.set(account, digest(password));
}

const pool = new Pool({ connectionTimeoutMillis: 3000 });
pool.on('error', (error) => console.error('Database connection error:', error.message));

const requestFields = `
  id, applicant, COALESCE(email, '') AS email, device, processor, serial, uuid, code,
  primary_approver AS primary, assigned_backup_approvers AS backups, products, term_type AS term,
  to_char(start_date, 'YYYY-MM-DD') AS start, left(start_time::text, 5) AS time, days,
  COALESCE(to_char(expiry_date, 'YYYY-MM-DD'), '') AS expiry, note, status,
  COALESCE(replaces::text, '') AS replaces, COALESCE(approved_by, '') AS "approvedBy",
  to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS created,
  COALESCE(to_char(issued_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'), '') AS "issuedAt",
  COALESCE(rejected_by, '') AS "rejectedBy", COALESCE(rejection_reason, '') AS "rejectionReason",
  COALESCE(to_char(rejected_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'), '') AS "rejectedAt"`;
const readableBy = '($1 = $2 OR $1 IN (applicant, primary_approver) OR $1 = ANY(assigned_backup_approvers))';
const assignedReviewer = '($2 = primary_approver OR $2 = ANY(assigned_backup_approvers))';
const visibleNotice = `((n.kind = 'issued' AND n.recipient = r.applicant) OR
  (n.kind = 'review_requested' AND (n.recipient = r.primary_approver OR n.recipient = ANY(r.assigned_backup_approvers))))`;
const requestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function sessionHash(req) {
  const token = req.headers.cookie?.split(';').map((item) => item.trim())
    .find((item) => item.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1);
  return token && /^[\w-]{43}$/.test(token) ? digest(token) : null;
}

async function signedInAccount(req) {
  const token = sessionHash(req);
  if (!token) return null;
  const result = await pool.query(`SELECT account FROM license_test_sessions
    WHERE token_hash = $1 AND expires_at > now()`, [token]);
  const account = result.rows[0]?.account;
  return accounts.has(account) ? account : null;
}

async function requireAccount(req, res, next) {
  const account = await signedInAccount(req);
  if (!account) return res.status(401).json({ message: '请先登录测试账号。' });
  req.account = account;
  next();
}

function requirePrimaryApprover(req, res, next) {
  if (req.account !== PRIMARY_APPROVER) return res.status(403).json({ message: '只有主审批人可以添加审批人。' });
  next();
}

function trimmed(body, field, max) {
  const value = typeof body[field] === 'string' ? body[field].trim() : '';
  return value.length <= max && !value.includes('\0') ? value : '';
}

async function findAssignedRequest(id, account) {
  const result = await pool.query(`SELECT ${requestFields} FROM license_requests
    WHERE id = $1 AND ${assignedReviewer}`, [id, account]);
  return result.rows[0];
}

function parseRequest(body) {
  const device = trimmed(body, 'device', 100);
  const processor = trimmed(body, 'processor', 100);
  const serial = trimmed(body, 'serial', 100);
  const uuid = trimmed(body, 'uuid', 100);
  if (!device || !processor || !serial || !uuid) {
    return { error: '请填写现场和三项设备标识。' };
  }

  if (body.backupApprovers != null || (body.backupApprover != null && body.backupApprover !== '')) {
    return { error: '审批流程已更新，请刷新页面后重新提交。' };
  }

  const duration = applicationTerm(body.term, body.days);
  if (!duration) return { error: '请选择有效的授权期限。固定天数须为正整数，并在系统支持的日期范围内。' };

  if (body.replaces) {
    return { error: '请从「新建申请」提交。' };
  }

  return { device, processor, serial, uuid, ...duration, note: trimmed(body, 'note', 500) };
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.method === 'POST' && !req.is('application/json')) {
    return res.status(415).json({ message: '请使用 JSON 提交操作。' });
  }
  next();
}, express.json({ limit: '16kb' }));

app.get('/api/health', async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ status: 'ready' });
});

app.post('/api/login', async (req, res) => {
  const { account, password } = req.body || {};
  const expected = accounts.get(account);
  if (!expected || typeof password !== 'string' || !timingSafeEqual(digest(password), expected)) {
    return res.status(401).json({ message: '账号或测试密码不正确。' });
  }

  const previous = sessionHash(req);
  await pool.query('DELETE FROM license_test_sessions WHERE expires_at <= now() OR token_hash = $1', [previous]);
  const token = randomBytes(32).toString('base64url');
  await pool.query('INSERT INTO license_test_sessions (token_hash, account, expires_at) VALUES ($1, $2, $3)',
    [digest(token), account, new Date(Date.now() + sessionLifetime)]);
  res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionLifetime }).json({ user: account });
});

app.post('/api/logout', async (req, res) => {
  const token = sessionHash(req);
  if (token) await pool.query('DELETE FROM license_test_sessions WHERE token_hash = $1', [token]);
  res.clearCookie(sessionCookie, cookieOptions).json({ user: null });
});

app.get('/api/workbench', async (req, res) => {
  const user = await signedInAccount(req);
  if (!user) return res.json({ user: null, records: [] });
  const result = await pool.query(`SELECT ${requestFields} FROM license_requests
    WHERE ${readableBy} ORDER BY created_at DESC, id`, [user, PRIMARY_APPROVER]);
  res.json({ user, records: result.rows });
});

app.route('/api/backup-approver').all(requireAccount, requirePrimaryApprover)
  .get(async (req, res) => {
    const result = await pool.query(`SELECT backup_approvers FROM license_backup_settings
      WHERE primary_approver = $1 AND applies_to_new_requests`, [req.account]);
    res.json({ backupApprovers: result.rows[0]?.backup_approvers ?? [],
      candidates: BACKUP_CANDIDATES.map((id) => ({ id, name: USERS[id].name })) });
  })
  .post(async (req, res) => {
    const { backupApprovers } = req.body || {};
    if (!Array.isArray(backupApprovers) || backupApprovers.some((id) => !BACKUP_CANDIDATES.includes(id))) {
      return res.status(400).json({ message: '请选择名单中的审批人，或选择无。' });
    }
    if (new Set(backupApprovers).size !== backupApprovers.length) {
      return res.status(400).json({ message: '同一位审批人只能选择一次。' });
    }
    await pool.query(`INSERT INTO license_backup_settings (primary_approver, backup_approvers, applies_to_new_requests)
      VALUES ($1, $2, true)
      ON CONFLICT (primary_approver) DO UPDATE SET backup_approvers = EXCLUDED.backup_approvers,
        applies_to_new_requests = true`, [req.account, backupApprovers]);
    res.json({ backupApprovers });
  });

app.get('/api/notifications', requireAccount, async (req, res) => {
  const result = await pool.query(`SELECT n.id, n.kind, n.request_id AS "requestId",
      n.read_at IS NOT NULL AS read,
      to_char(n.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS created,
      to_char(r.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS "requestCreated",
      r.applicant, r.device, r.status
    FROM license_notifications AS n JOIN license_requests AS r ON r.id = n.request_id
    WHERE n.recipient = $1 AND ${visibleNotice} ORDER BY n.created_at DESC, n.id`, [req.account]);
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({ notifications: result.rows.map((notice) => buildNotificationCard(notice, origin)) });
});

app.post('/api/notifications/:id/read', requireAccount, async (req, res) => {
  if (!requestIdPattern.test(req.params.id)) return res.status(404).json({ message: '找不到这条消息卡片。' });
  const result = await pool.query(`UPDATE license_notifications AS n SET read_at = COALESCE(n.read_at, now())
    FROM license_requests AS r WHERE n.request_id = r.id AND n.id = $1 AND n.recipient = $2 AND ${visibleNotice}`,
  [req.params.id, req.account]);
  if (!result.rowCount) return res.status(404).json({ message: '找不到这条消息卡片。' });
  res.json({ read: true });
});

app.post('/api/requests', requireAccount, async (req, res) => {
  if (req.account !== 'lin') return res.status(403).json({ message: '当前测试账号没有申请权限。' });
  const input = parseRequest(req.body || {});
  if (input.error) return res.status(400).json({ message: input.error });
  const result = await pool.query(`WITH saved AS (INSERT INTO license_requests
    (id, applicant, device, processor, serial, uuid, code, primary_approver, assigned_backup_approvers,
     term_type, start_date, start_time, days, expiry_date, note)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
      COALESCE((SELECT backup_approvers FROM license_backup_settings WHERE primary_approver = $8 AND applies_to_new_requests), '{}'),
      $9, $10, $11, $12, $13, $14)
    RETURNING *), queued AS (
      INSERT INTO license_notifications (request_id, recipient, kind)
      SELECT saved.id, recipient, 'review_requested' FROM saved
      CROSS JOIN LATERAL unnest(ARRAY[saved.primary_approver] || saved.assigned_backup_approvers) AS reviewers(recipient)
      ON CONFLICT (request_id, recipient, kind) DO NOTHING
    ) SELECT ${requestFields} FROM saved`, [randomUUID(), req.account, input.device, input.processor,
    input.serial, input.uuid, makeCode(input.processor, input.serial, input.uuid), PRIMARY_APPROVER,
    input.term, input.start, input.time, input.days, input.expiry, input.note]);
  res.status(201).json({ record: result.rows[0] });
});

app.post('/api/requests/:id/approve', requireAccount, async (req, res) => {
  const { id } = req.params;
  if (!requestIdPattern.test(id)) return res.status(404).json({ message: '找不到该申请。' });

  const record = await findAssignedRequest(id, req.account);
  if (!record) return res.status(404).json({ message: '申请不存在，或当前账号没有批准权限。' });
  if (record.status === 'issued') return res.json({ record, alreadyIssued: true });
  if (record.status === 'rejected') return res.status(409).json({ message: '该申请已驳回。' });

  const file = Buffer.from(licenseText(record), 'utf8');
  const updated = await pool.query(`WITH issued AS (UPDATE license_requests
    SET status = 'issued', approved_by = $2, issued_at = now(), file_content = $3
    WHERE id = $1 AND status = 'pending' AND ${assignedReviewer}
    RETURNING *), queued AS (
      INSERT INTO license_notifications (request_id, recipient, kind)
      SELECT id, applicant, 'issued' FROM issued
      ON CONFLICT (request_id, recipient, kind) DO NOTHING
    ) SELECT ${requestFields} FROM issued`, [id, req.account, file]);
  if (updated.rowCount) return res.json({ record: updated.rows[0], alreadyIssued: false });

  const final = await findAssignedRequest(id, req.account);
  if (final?.status === 'issued') return res.json({ record: final, alreadyIssued: true });
  if (final?.status === 'rejected') return res.status(409).json({ message: '该申请已驳回。' });
  return res.status(409).json({ message: '申请状态已变化，请刷新后重试。' });
});

app.post('/api/requests/:id/reject', requireAccount, async (req, res) => {
  const { id } = req.params;
  if (!requestIdPattern.test(id)) return res.status(404).json({ message: '找不到该申请。' });
  const reason = trimmed(req.body || {}, 'reason', 500);
  if (!reason) return res.status(400).json({ message: '请填写驳回理由，最多 500 字。' });

  const result = await pool.query(`UPDATE license_requests
    SET status = 'rejected', rejected_by = $2, rejected_at = now(), rejection_reason = $3
    WHERE id = $1 AND status = 'pending' AND ${assignedReviewer}
    RETURNING ${requestFields}`, [id, req.account, reason]);
  if (result.rowCount) return res.json({ record: result.rows[0], alreadyRejected: false });

  const record = await findAssignedRequest(id, req.account);
  if (!record) return res.status(404).json({ message: '申请不存在，或当前账号没有驳回权限。' });
  if (record.status === 'rejected') return res.json({ record, alreadyRejected: true });
  if (record.status === 'issued') return res.status(409).json({ message: '该申请已发放。' });
  return res.status(409).json({ message: '申请状态已变化，请刷新后重试。' });
});

app.get('/api/requests/:id/file', requireAccount, async (req, res) => {
  const { id } = req.params;
  if (!requestIdPattern.test(id)) return res.status(404).json({ message: '找不到该授权文件。' });
  const result = await pool.query(`SELECT device, file_content FROM license_requests
    WHERE id = $1 AND applicant = $2 AND status = 'issued'`, [id, req.account]);
  const file = result.rows[0];
  if (!file) return res.status(404).json({ message: '文件尚未发放，或当前账号没有下载权限。' });
  res.attachment(licenseFileName(file.device)).type('text/plain; charset=utf-8').send(file.file_content);
});

app.get('/', (req, res) => res.sendFile(join(projectRoot, 'index.html')));
for (const filename of ['index.html', 'domain.js', 'app.js', 'styles.css', 'workbench-logo-transparent.png']) {
  app.get(`/${filename}`, (req, res) => res.sendFile(join(projectRoot, filename)));
}

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.status === 400) return res.status(400).json({ message: '提交的数据格式有误。' });
  if (error.status === 413) return res.status(413).json({ message: '提交的数据太长。' });
  console.error('Request failed:', error.message);
  res.status(500).json({ message: '服务暂时无法处理，请重试。' });
});

async function start() {
  await pool.query(await readFile(join(__dirname, 'schema.sql'), 'utf8'));
  const listener = app.listen(port, address, () => console.log(`License test server ready on ${address}:${port}`));
  listener.on('error', (error) => {
    console.error('Unable to start:', error.message);
    pool.end().finally(() => { process.exitCode = 1; });
  });
}

start().catch(async (error) => {
  console.error('Unable to initialize the database:', error.message);
  await pool.end();
  process.exitCode = 1;
});
