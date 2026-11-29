import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../lib/db.js';
import { logger } from '../lib/logger.js';

/**
 * WhatsApp Cloud API sender (Loopdesk number). Alerts/reports in Hinglish.
 * Inside the 24h customer window we send interactive buttons; outside it Meta needs an
 * approved template, so we fall back to `${prefix}_ads_alert` / `${prefix}_ads_report`
 * (see docs/WHATSAPP_TEMPLATES.md for the template bodies to submit).
 */
const OUTSIDE_WINDOW_CODES = new Set([131047, 131026]);
export const sentLog = []; // used in log mode / tests

/**
 * Loopdesk number (bundle rule: one client = one WhatsApp number, Nov 2026).
 * For a business that came from the Loopdesk hub (orgs.hub_business_id) and
 * when HUB_API_URL is set, we don't call Meta ourselves: Loopdesk sends from
 * the business's number and passes the owner's replies back to
 * POST /api/hub/whatsapp/inbound (hub/routes.js).
 *
 *   POST {HUB_API_URL}/api/hub/tools/wayne-ads/whatsapp/send
 *   Bearer HS256 (HUB_SECRET): iss "wayne-ads", aud "regulars-hub",
 *   sub <hub business id>, purpose "whatsapp-send", jti, exp 2 min
 *   { to, message, conversation: "open" | "closed" }  -> { messageId }
 *
 * "conversation" tells Loopdesk whether the owner is in the middle of an ad
 * chat with us (collecting / preview / awaiting a change), so it passes the
 * owner's next typed answer here instead of to its own assistant.
 * Outside the owner's 24-hour window Loopdesk answers 409 with metaCode
 * 131047, and we fall back to a template (as with Meta directly).
 */
export const hubWhatsappOn = () => Boolean(config.hub.secret && config.hub.apiUrl);
let hubFetch = (u, i) => fetch(u, i);
export function setHubFetch(fn) { hubFetch = fn; } // tests

export function hubToolToken(hubBusinessId, purpose) {
  return jwt.sign({ purpose, jti: crypto.randomUUID() }, config.hub.secret,
    { algorithm: 'HS256', issuer: config.hub.audience, audience: 'regulars-hub', subject: String(hubBusinessId), expiresIn: '2m' });
}

const OPEN_STATES = new Set(['collecting', 'preview', 'awaiting_change']);
/** Is this owner mid-way through an ad chat? (Loopdesk routes their next typed message to us.) */
export async function conversationState(orgId, to) {
  const { rows } = await query('SELECT state FROM wa_conversations WHERE org_id = $1 AND wa_number = $2', [orgId, String(to).replace(/\D/g, '')]).catch(() => ({ rows: [] }));
  return OPEN_STATES.has(rows[0]?.state) ? 'open' : 'closed';
}

/** The org's Loopdesk business id when its WhatsApp goes through the hub, else null. */
export async function hubBusinessFor(orgId) {
  if (!orgId || !hubWhatsappOn()) return null;
  const { rows } = await query('SELECT hub_business_id FROM orgs WHERE id = $1', [orgId]);
  return rows[0]?.hub_business_id || null;
}

async function postViaHub(hubBusinessId, orgId, payload) {
  const { to, ...message } = payload;
  const url = `${config.hub.apiUrl.replace(/\/$/, '')}/api/hub/tools/wayne-ads/whatsapp/send`;
  const res = await hubFetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${hubToolToken(hubBusinessId, 'whatsapp-send')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ to, message, conversation: await conversationState(orgId, to) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.messageId) {
    const err = new Error(json.error?.message || `Loopdesk WhatsApp send failed (HTTP ${res.status})`);
    err.code = json.error?.metaCode || json.error?.code;
    throw err;
  }
  return { messages: [{ id: json.messageId }] };
}

async function post(payload, orgId = null) {
  const hubBusinessId = await hubBusinessFor(orgId);
  if (hubBusinessId) return postViaHub(hubBusinessId, orgId, payload);
  if (config.whatsapp.mode === 'log') {
    sentLog.push(payload);
    logger.info({ to: payload.to, type: payload.type }, 'whatsapp (log mode)');
    return { messages: [{ id: `log-${sentLog.length}` }] };
  }
  const url = `${config.meta.graphBase}/${config.meta.apiVersion}/${config.whatsapp.phoneNumberId}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.whatsapp.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const err = new Error(json.error?.message || 'WhatsApp send failed');
    err.code = json.error?.code;
    throw err;
  }
  return json;
}

async function record(orgId, to, payload, res) {
  await query('INSERT INTO wa_messages (org_id, wa_number, direction, body, wa_message_id) VALUES ($1,$2,$3,$4,$5)',
    [orgId || null, to, 'out', JSON.stringify(payload), res?.messages?.[0]?.id || null]).catch(() => {});
}

export async function sendText(orgId, to, body) {
  const payload = { to, type: 'text', text: { body: body.slice(0, 4096) } };
  try {
    const res = await post(payload, orgId);
    await record(orgId, to, payload, res);
    return res;
  } catch (e) {
    // Through Loopdesk we learn up front that the owner's 24h window is closed.
    if (!OUTSIDE_WINDOW_CODES.has(e.code)) throw e;
    return sendTemplate(orgId, to, 'ads_update', [body.slice(0, 1000)]);
  }
}

/** buttons: [{id, title}] max 3, title max 20 chars */
export async function sendButtons(orgId, to, body, buttons, { imageUrl, templateFallback = 'ads_alert' } = {}) {
  const payload = {
    to, type: 'interactive',
    interactive: {
      type: 'button',
      ...(imageUrl ? { header: { type: 'image', image: { link: imageUrl } } } : {}),
      body: { text: body.slice(0, 1024) },
      action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  };
  try {
    const res = await post(payload, orgId);
    await record(orgId, to, payload, res);
    return res;
  } catch (e) {
    if (!OUTSIDE_WINDOW_CODES.has(e.code)) throw e;
    return sendTemplate(orgId, to, templateFallback, [body.slice(0, 1000)], buttons.map((b) => b.id));
  }
}

export async function sendTemplate(orgId, to, name, bodyParams = [], quickReplyPayloads = []) {
  const components = [{ type: 'body', parameters: bodyParams.map((t) => ({ type: 'text', text: t })) }];
  quickReplyPayloads.forEach((p, i) => components.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: p }] }));
  const payload = { to, type: 'template', template: { name: `${config.whatsapp.templatePrefix}_${name}`, language: { code: 'en' }, components } };
  const res = await post(payload, orgId);
  await record(orgId, to, payload, res);
  return res;
}

export async function ownerNumber(orgId) {
  const { rows } = await query('SELECT whatsapp_number FROM orgs WHERE id = $1', [orgId]);
  return rows[0]?.whatsapp_number || null;
}

export async function notifyOwner(orgId, body, buttons) {
  const to = await ownerNumber(orgId);
  if (!to) { logger.warn({ orgId }, 'no owner whatsapp number, skipping notify'); return null; }
  try {
    return buttons?.length ? await sendButtons(orgId, to, body, buttons) : await sendText(orgId, to, body);
  } catch (e) {
    logger.error({ orgId, err: e.message }, 'whatsapp notify failed');
    return null;
  }
}
