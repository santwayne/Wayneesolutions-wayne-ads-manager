// Google Ads connect flow (Dec 2026: "not able to connect Google Ads", Settings hidden in the header).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { config } from '../src/config.js';
import { pool, query } from '../src/lib/db.js';
import { migrate } from '../src/db/migrate.js';
import { encryptSecret } from '../src/lib/crypto.js';
import { createApp } from '../src/app.js';
import { setGoogleFetch, googleSetupMissing } from '../src/google/ads.js';

config.tokenEncKey = crypto.randomBytes(32).toString('base64');
let server; let base; let ownerTok; let viewerTok; let staffTok; let orgId; let agencyId;
const api = async (method, path, body, tok) => {
  const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, body: j, headers: res.headers };
};
const user = async (email) => (await query('INSERT INTO users (email, name, password_hash) VALUES ($1,$1,$2) RETURNING id', [email, await bcrypt.hash('password123', 4)])).rows[0].id;
const login = async (email) => (await api('POST', '/api/auth/login', { email, password: 'password123' })).body.token;

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  agencyId = (await query("INSERT INTO orgs (name, type) VALUES ('Wayne','agency') RETURNING id")).rows[0].id;
  orgId = (await query("INSERT INTO orgs (name, type) VALUES ('Dogra Photography','business') RETURNING id")).rows[0].id;
  const o = await user('owner@dogra.test'); const v = await user('viewer@dogra.test'); const s = await user('staff@wayne.test');
  await query("INSERT INTO memberships VALUES ($1,$2,'owner')", [o, orgId]);
  await query("INSERT INTO memberships VALUES ($1,$2,'viewer')", [v, orgId]);
  await query("INSERT INTO memberships VALUES ($1,$2,'owner')", [s, agencyId]);
  await query("INSERT INTO memberships VALUES ($1,$2,'manager')", [s, orgId]); // Wayne staff added to the client as manager
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  ownerTok = await login('owner@dogra.test'); viewerTok = await login('viewer@dogra.test'); staffTok = await login('staff@wayne.test');
});
test.after(async () => { server.close(); await pool.end(); });

test('not set up on the server: clear message, not a broken Google page', async () => {
  config.google = { ...config.google, clientId: '', clientSecret: '', developerToken: '' };
  assert.deepEqual(googleSetupMissing(), ['GOOGLE_ADS_CLIENT_ID', 'GOOGLE_ADS_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN']);
  const st = await api('GET', `/api/orgs/${orgId}/google/status`, null, ownerTok);
  assert.equal(st.body.configured, false); assert.match(st.body.redirectUri, /\/google\/callback$/);
  const r = await api('GET', `/api/orgs/${orgId}/google/login-url`, null, ownerTok);
  assert.equal(r.status, 503); assert.match(JSON.stringify(r.body), /GOOGLE_ADS_CLIENT_ID/);
});

test('owner and Wayne staff can connect; a viewer cannot', async () => {
  config.google = { ...config.google, clientId: 'cid.apps.googleusercontent.com', clientSecret: 'sec', developerToken: 'dev' };
  assert.equal((await api('GET', `/api/orgs/${orgId}/google/login-url`, null, ownerTok)).status, 200);
  const staff = await api('GET', `/api/orgs/${orgId}/google/login-url`, null, staffTok);
  assert.equal(staff.status, 200); assert.match(staff.body.url, /accounts\.google\.com/);
  assert.equal((await api('GET', `/api/orgs/${orgId}/google/login-url`, null, viewerTok)).status, 403);
  assert.equal((await api('GET', `/api/orgs/${orgId}/google/status`, null, viewerTok)).body.canConnect, false);
});

test('callback: every failure goes back to Settings with a reason; success stores the token', async () => {
  const state = jwt.sign({ org: orgId, u: 1, k: 'google' }, config.jwtSecret, { expiresIn: '10m' });
  let r = await api('GET', `/google/callback?error=access_denied&state=${state}`);
  assert.equal(r.status, 302); assert.match(r.headers.get('location'), new RegExp(`/orgs/${orgId}/settings\\?google=error`));
  r = await api('GET', '/google/callback?code=x&state=bad');
  assert.match(r.headers.get('location'), /google=error/);
  setGoogleFetch(async () => ({ ok: true, json: async () => ({ access_token: 'at' }) })); // no refresh token
  r = await api('GET', `/google/callback?code=x&state=${state}`);
  assert.match(new URL(r.headers.get('location')).searchParams.get('reason'), /refresh token/);
  setGoogleFetch(async () => ({ ok: true, json: async () => ({ access_token: 'at', refresh_token: 'rt' }) }));
  r = await api('GET', `/google/callback?code=x&state=${state}`);
  assert.match(r.headers.get('location'), /google=connected/);
  assert.equal((await api('GET', `/api/orgs/${orgId}/google/status`, null, ownerTok)).body.connected, true);
});

test('accounts list shows names and MCC client accounts, and an MCC client is added with login-customer-id', async () => {
  const seen = [];
  setGoogleFetch(async (url, init = {}) => {
    const u = String(url); const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
    seen.push({ u, login: init.headers?.['login-customer-id'] });
    if (u.includes('oauth2')) return { ok: true, json: async () => ({ access_token: 'at' }) };
    if (u.endsWith('customers:listAccessibleCustomers')) return { ok: true, json: async () => ({ resourceNames: ['customers/1111111111', 'customers/2222222222'] }) };
    if (u.includes('customers/1111111111/googleAds:search') && body.query.includes('FROM customer_client')) return { ok: true, json: async () => ({ results: [{ customerClient: { id: '3333333333', descriptiveName: 'Dogra Photography', manager: false, status: 'ENABLED' } }] }) };
    if (u.includes('customers/1111111111/')) return { ok: true, json: async () => ({ results: [{ customer: { id: '1111111111', descriptiveName: 'Wayne MCC', manager: true } }] }) };
    if (u.includes('customers/2222222222/')) return { ok: true, json: async () => ({ results: [{ customer: { id: '2222222222', descriptiveName: 'Own account', manager: false } }] }) };
    if (u.includes('customers/3333333333/')) return { ok: true, json: async () => ({ results: [{ customer: { descriptiveName: 'Dogra Photography', currencyCode: 'INR' } }] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
  const list = (await api('GET', `/api/orgs/${orgId}/google/customers`, null, ownerTok)).body;
  assert.deepEqual(list.map((c) => [c.id, c.name, c.manager, c.loginCustomerId]), [
    ['1111111111', 'Wayne MCC', true, null], ['3333333333', 'Dogra Photography', false, '1111111111'], ['2222222222', 'Own account', false, null]]);
  const add = await api('POST', `/api/orgs/${orgId}/google/accounts`, { customerId: '333-333-3333', loginCustomerId: '1111111111' }, ownerTok);
  assert.equal(add.status, 201); assert.equal(add.body.name, 'Dogra Photography');
  assert.equal(seen.filter((s) => s.u.includes('customers/3333333333/')).at(-1).login, '1111111111');
  const st = (await api('GET', `/api/orgs/${orgId}/google/status`, null, ownerTok)).body;
  assert.equal(st.accounts[0].customer_id, '3333333333');
});
