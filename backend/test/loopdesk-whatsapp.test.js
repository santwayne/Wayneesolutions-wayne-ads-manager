import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { config } from '../src/config.js';
import { pool, query } from '../src/lib/db.js';
import { migrate } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';
import { setGraphFactory } from '../src/actions/service.js';
import { setWizardGraphFactory } from '../src/wizard/service.js';
import { enqueued } from '../src/jobs/queues.js';
import { setHubFetch, sentLog } from '../src/notify/whatsapp.js';
import { handleInbound, setUrlFetch } from '../src/whatsapp-mode/conversation.js';

/**
 * Loopdesk number (Nov 2026): a Loopdesk client's WhatsApp goes through Loopdesk,
 * the owner's replies come back via /api/hub/whatsapp/inbound, and Loopdesk's
 * assistant can turn an approved post into an ad (/api/hub/ads/from-post).
 */
let seq = 1;
const fake = async () => ({
  post: async (path) => {
    if (path.endsWith('/adimages')) return { images: { x: { hash: `hash${seq++}`, url: 'https://cdn.example/post.jpg' } } };
    if (/\/(campaigns|adsets|ads|adcreatives|leadgen_forms)$/.test(path)) return { id: String(seq++) };
    return { success: true };
  },
  get: async (path) => (path.endsWith('/delivery_estimate') ? { data: [{ estimate_mau_lower_bound: 80000, estimate_mau_upper_bound: 120000 }] } : {}),
  getAll: async () => [], batch: async () => [],
});
setGraphFactory(fake); setWizardGraphFactory(fake);

const HUB_ID = 'ld-biz-77';
const OWNER = '919800000077';
config.hub.secret = 'hub-secret-for-tests-0123456789abcdef';
config.hub.apiUrl = 'https://loopdesk.test';

let server; let base; let orgId;
const hubCalls = [];
let hubReply = () => ({ status: 200, body: { messageId: `wamid.${hubCalls.length}` } });
setHubFetch(async (url, init) => {
  const body = JSON.parse(init.body);
  hubCalls.push({ url, auth: init.headers.authorization, body });
  const r = hubReply(body);
  return { ok: r.status < 300, status: r.status, json: async () => r.body };
});
const lastSent = () => hubCalls[hubCalls.length - 1].body;

const hubToken = (purpose, sub = HUB_ID) => jwt.sign({ jti: crypto.randomUUID(), purpose }, config.hub.secret, { algorithm: 'HS256', issuer: 'regulars-hub', audience: 'wayne-ads', subject: sub, expiresIn: '2m' });
const api = async (method, path, body, purpose) => {
  const res = await fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${hubToken(purpose)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, body: j };
};

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const prov = await api('POST', '/api/hub/provision', {
    hubBusinessId: HUB_ID, active: true,
    business: { name: 'UJOY Bubble Tea', sector: 'RESTAURANT', country: 'IN', phone: `+${OWNER}` },
    owner: { name: 'Owner', email: 'owner@ujoy-ld.test', phone: `+${OWNER}` },
  }, 'provision');
  assert.equal(prov.status, 200, JSON.stringify(prov.body));
  orgId = Number(prov.body.accountId);
  await query("INSERT INTO ad_accounts (org_id, meta_account_id, sector_template, page_id) VALUES ($1,'act_ld','restaurant','pg_ld')", [orgId]);
  await query('INSERT INTO wallets (org_id, balance) VALUES ($1, 50000) ON CONFLICT (org_id) DO UPDATE SET balance = 50000', [orgId]).catch(() => {});
  const png = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#1f6feb' } })
    .composite([{ input: Buffer.from('<svg width="1080" height="1080"><rect x="150" y="150" width="400" height="600" fill="white"/></svg>') }]).png().toBuffer();
  setUrlFetch(async (u) => {
    assert.equal(u, 'https://loopdesk.test/api/media/posters/p1.png');
    return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => png };
  });
});
test.after(async () => { server.close(); await pool.end(); });

test('hub routes refuse a wrong purpose, a reused token and an unknown business', async () => {
  assert.equal((await api('POST', '/api/hub/whatsapp/inbound', { messages: [] }, 'sso')).status, 401);
  const t = hubToken('whatsapp-inbound');
  const once = await fetch(`${base}/api/hub/whatsapp/inbound`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{"messages":[]}' });
  assert.equal(once.status, 200);
  const again = await fetch(`${base}/api/hub/whatsapp/inbound`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{"messages":[]}' });
  assert.equal(again.status, 401);
  const other = await fetch(`${base}/api/hub/ads/summary`, { headers: { authorization: `Bearer ${hubToken('ads-summary', 'nobody')}` } });
  assert.equal(other.status, 404);
});

test('approved Loopdesk post -> ad draft with its picture and words -> questions and preview go out through Loopdesk', async () => {
  hubCalls.length = 0;
  const r = await api('POST', '/api/hub/ads/from-post', {
    ownerPhone: `+${OWNER}`, text: 'Is weekend har bubble tea pe 20% off! Aaj hi aaiye UJOY Model Town.',
    headline: 'Weekend 20% off', offer: '20% off every bubble tea this weekend', imageUrl: 'https://loopdesk.test/api/media/posters/p1.png', dailyBudget: 500,
  }, 'ads-from-post');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.asked, 'goal'); // offer + picture known: only lead type and location are asked
  const { rows: [d] } = await query('SELECT data FROM wizard_drafts WHERE id = $1', [r.body.draftId]);
  assert.deepEqual(d.data.primaryTexts, ['Is weekend har bubble tea pe 20% off! Aaj hi aaiye UJOY Model Town.']);
  assert.equal(d.data.dailyBudget, 500);
  assert.equal(d.data.maxDailyBudget, 500); // never above the owner's number
  assert.equal(d.data.media.length, 1);
  assert.equal(d.data.media[0].imageHash.startsWith('hash'), true);

  // Sent through Loopdesk (not Meta), signed as wayne-ads for this business, conversation open.
  assert.equal(sentLog.length, 0);
  const call = hubCalls[hubCalls.length - 1];
  assert.equal(call.url, 'https://loopdesk.test/api/hub/tools/wayne-ads/whatsapp/send');
  const claims = jwt.verify(call.auth.slice(7), config.hub.secret, { audience: 'regulars-hub', issuer: 'wayne-ads' });
  assert.equal(claims.sub, HUB_ID); assert.equal(claims.purpose, 'whatsapp-send');
  assert.equal(call.body.to, OWNER);
  assert.equal(call.body.conversation, 'open');
  assert.match(call.body.message.text.body, /Leads kaise chahiye/);
  assert.match(call.body.message.text.body, /location pin/);

  // Owner answers on the Loopdesk number; Loopdesk passes it on; the worker runs it.
  enqueued.length = 0;
  const inb = await api('POST', '/api/hub/whatsapp/inbound', { messages: [{ from: OWNER, id: 'wamid.in1', type: 'text', text: { body: '2' } }] }, 'whatsapp-inbound');
  assert.equal(inb.body.queued, 1);
  const job = enqueued.find((e) => e.jobName === 'inbound');
  assert.equal(job.data.orgId, orgId);
  await handleInbound(job.data);
  assert.match(lastSent().message.text.body, /location pin/);
  // Same message again (Loopdesk retry) is not queued twice.
  assert.equal((await api('POST', '/api/hub/whatsapp/inbound', { messages: [{ from: OWNER, id: 'wamid.in1', type: 'text', text: { body: '2' } }] }, 'whatsapp-inbound')).body.queued, 0);

  const res = await handleInbound({ orgId, from: OWNER, type: 'location', location: { latitude: 30.89, longitude: 75.83, name: 'Model Town' } });
  assert.equal(res.preview, true);
  const prev = lastSent();
  assert.equal(prev.message.type, 'interactive');
  assert.match(prev.message.interactive.body.text, /20% off/);
  assert.match(prev.message.interactive.body.text, /Weekend 20% off/);
  assert.match(prev.message.interactive.body.text, /₹500\/din/);
  assert.equal(prev.message.interactive.header.image.link, 'https://cdn.example/post.jpg');
  assert.equal(prev.conversation, 'open');
  assert.equal(prev.message.interactive.action.buttons[0].reply.id, `draft:${r.body.draftId}:launch`);
});

test('Loopdesk sends the business pin: the location is not asked, the area shows on the draft', async () => {
  hubCalls.length = 0;
  const r = await api('POST', '/api/hub/ads/from-post', {
    ownerPhone: `+${OWNER}`, text: 'Diwali offer: 15% off on every shoot.', headline: 'Diwali 15% off', imageUrl: 'https://loopdesk.test/api/media/offers/m1.jpg', dailyBudget: 300,
    location: { lat: 30.8901, lng: 75.8302, label: 'Model Town, Ludhiana' },
  }, 'ads-from-post');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { rows: [d] } = await query('SELECT data FROM wizard_drafts WHERE id = $1', [r.body.draftId]);
  assert.deepEqual(d.data.location, { lat: 30.8901, lng: 75.8302, label: 'Model Town, Ludhiana' });
  assert.equal(d.data.area, 'Model Town, Ludhiana');
  const call = hubCalls[hubCalls.length - 1];
  assert.match(call.body.message.text.body, /Leads kaise chahiye/);
  assert.doesNotMatch(call.body.message.text.body, /location pin/);
});

test("outside the owner's 24h window Loopdesk says so up front and we send the approved template", async () => {
  hubCalls.length = 0;
  hubReply = (b) => (b.message.type === 'template'
    ? { status: 200, body: { messageId: 'wamid.tpl' } }
    : { status: 409, body: { error: { code: 'OUTSIDE_WINDOW', message: 'Owner has not written in 24 hours', metaCode: 131047 } } });
  await handleInbound({ orgId, from: OWNER, type: 'text', text: 'area 5 km karo' });
  const tpl = lastSent();
  assert.equal(tpl.message.type, 'template');
  assert.equal(tpl.message.template.name, 'loopdesk_ads_preview');
  assert.equal(tpl.message.template.components.filter((c) => c.type === 'button').length, 2);

  const { sendText } = await import('../src/notify/whatsapp.js');
  await sendText(orgId, OWNER, 'Ad paused: budget khatam');
  assert.equal(lastSent().message.template.name, 'loopdesk_ads_update');
  hubReply = () => ({ status: 200, body: { messageId: `wamid.${hubCalls.length}` } });
});

test('ads summary for the owner\'s "is hafte ka result" question', async () => {
  const today = new Date().toISOString().slice(0, 10);
  await query("INSERT INTO insights_daily (org_id, level, object_id, date, spend, leads, impressions, clicks) VALUES ($1,'account','act_ld',$2,3500,14,40000,900)", [orgId, today]);
  const r = await api('GET', '/api/hub/ads/summary?days=7', null, 'ads-summary');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.spend, 3500); assert.equal(r.body.leads, 14); assert.equal(r.body.cpl, 250); assert.equal(r.body.days, 7);
});
