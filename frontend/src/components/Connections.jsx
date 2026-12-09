import React, { useEffect, useState } from 'react';
import { api, inr } from '../api.js';

/** Phase 2 settings: self-serve Meta connect + Google Ads. */
export default function Connections({ orgId, owner, templates, onChange }) {
  const [meta, setMeta] = useState([]); const [assets, setAssets] = useState(null); const [pick, setPick] = useState({ sector: 'other' });
  const [gCust, setGCust] = useState(null); const [gCamps, setGCamps] = useState([]); const [err, setErr] = useState('');
  const [gStatus, setGStatus] = useState(null); const [gErr, setGErr] = useState(''); const [gManual, setGManual] = useState('');
  const load = () => {
    api('GET', `/orgs/${orgId}/meta/connection`).then(setMeta).catch(() => {});
    api('GET', `/orgs/${orgId}/google/campaigns`).then(setGCamps).catch(() => {});
    api('GET', `/orgs/${orgId}/google/status`).then(setGStatus).catch(() => {});
  };
  useEffect(() => { load(); }, [orgId]);
  const run = (fn) => async (...a) => { setErr(''); try { await fn(...a); } catch (x) { setErr(x.message); } };
  const metaLogin = run(async () => { window.location.href = (await api('GET', `/orgs/${orgId}/meta/login-url`)).url; });
  const loadAssets = run(async () => setAssets(await api('GET', `/orgs/${orgId}/meta/my-assets`)));
  const attach = run(async () => {
    const page = assets.pages.find((p) => p.id === pick.page);
    await api('POST', `/orgs/${orgId}/meta/attach`, { metaAccountId: pick.account, pageId: pick.page, instagramId: page?.instagramId, sectorTemplate: pick.sector });
    setAssets(null); onChange?.();
  });
  // Google errors show inside the Google card (Dec 2026: "connect nahi ho raha" with no message).
  const grun = (fn) => async (...a) => { setGErr(''); try { await fn(...a); } catch (x) { setGErr(x.message); } };
  const googleLogin = grun(async () => { window.location.href = (await api('GET', `/orgs/${orgId}/google/login-url`)).url; });
  const loadCust = grun(async () => { const list = await api('GET', `/orgs/${orgId}/google/customers`); setGCust(list); if (!list.length) setGErr('Is Google login se koi Google Ads account nahi mila. Sahi Gmail se connect karein, ya neeche Customer ID daalein.'); });
  const addCust = grun(async (c) => { await api('POST', `/orgs/${orgId}/google/accounts`, { customerId: c.id, loginCustomerId: c.loginCustomerId || undefined }); setGCust(null); setGManual(''); load(); });
  const gToggle = run(async (c) => { await api('POST', `/orgs/${orgId}/google/campaigns/${c.campaign_id}/status`, { status: c.status === 'ENABLED' ? 'PAUSED' : 'ENABLED' }); load(); });
  const active = meta.find((m) => m.status === 'active' && m.kind === 'user');
  const expired = meta.find((m) => m.status === 'expired');

  return (
    <div className="grid g2" style={{ marginTop: 14 }}>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Meta (Facebook / Instagram)</h2>
        {active ? <p><span className="pill green">Connected</span> <span className="muted">{active.expires_at ? `expiry ${new Date(active.expires_at).toLocaleDateString('en-IN')}` : ''}</span></p>
          : expired ? <p><span className="pill red">Expire ho gaya</span> dobara connect karein</p> : <p className="muted">Agency mode mein Wayne ka Business Manager use hota hai. Khud chalana hai toh connect karein.</p>}
        {owner && <div className="row"><button className="primary" onClick={metaLogin}>{active ? 'Reconnect' : 'Meta connect karo'}</button>{active && <button onClick={loadAssets}>Ad account chuno</button>}</div>}
        {assets && (
          <div style={{ marginTop: 12 }}>
            <label>Ad account</label><select onChange={(e) => setPick({ ...pick, account: e.target.value })}><option value="">—</option>{assets.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.id})</option>)}</select>
            <label>Facebook Page</label><select onChange={(e) => setPick({ ...pick, page: e.target.value })}><option value="">—</option>{assets.pages.map((p) => <option key={p.id} value={p.id} disabled={!p.canAdvertise}>{p.name}{p.canAdvertise ? '' : ' (ADVERTISE access nahi)'}</option>)}</select>
            <label>Business type</label><select value={pick.sector} onChange={(e) => setPick({ ...pick, sector: e.target.value })}>{templates.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
            <button className="primary" style={{ marginTop: 10 }} disabled={!pick.account || !pick.page} onClick={attach}>Jodo</button>
          </div>
        )}
      </div>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Google Ads</h2>
        {gStatus && !gStatus.configured ? (
          <p className="muted">Google Ads abhi server pe set nahi hai (Wayne team: backend .env me {gStatus.missing.join(', ')} bharo; Google Cloud me redirect URI <code>{gStatus.redirectUri}</code>).</p>
        ) : gStatus?.connected ? (
          <p><span className="pill green">Connected</span> <span className="muted">{gStatus.accounts.length ? gStatus.accounts.map((a) => `${a.name || a.customer_id} (${a.customer_id})`).join(', ') : 'Ab "Account chuno" dabao'}</span></p>
        ) : <p className="muted">Google Search ads chalane ke liye Google Ads account connect karein.</p>}
        {gStatus?.canConnect !== false ? (
          <div className="row">
            <button className={gStatus?.connected ? '' : 'primary'} disabled={gStatus && !gStatus.configured} onClick={googleLogin}>{gStatus?.connected ? 'Reconnect' : 'Google Ads connect karo'}</button>
            {gStatus?.connected && <button onClick={loadCust}>Account chuno</button>}
          </div>
        ) : <p className="muted">Google Ads sirf business owner ya Wayne team connect kar sakti hai.</p>}
        {gCust && (
          <div style={{ marginTop: 10 }}>
            {gCust.map((c) => (
              <div key={`${c.id}-${c.loginCustomerId || ''}`} className="row spread check">
                <span>{c.name || 'Bina naam'} <span className="muted">({c.id.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3')}{c.via ? ` · ${c.via} ke through` : ''}{c.manager ? ' · manager account' : ''})</span>{c.error && <div className="err">{c.error}</div>}</span>
                {!c.manager && <button onClick={() => addCust(c)}>Jodo</button>}
              </div>
            ))}
          </div>
        )}
        {gStatus?.connected && gStatus?.canConnect !== false && (
          <div className="row" style={{ marginTop: 10 }}>
            <input placeholder="Customer ID (123-456-7890)" value={gManual} onChange={(e) => setGManual(e.target.value)} style={{ maxWidth: 220 }} />
            <button disabled={gManual.replace(/\D/g, '').length !== 10} onClick={() => addCust({ id: gManual.replace(/\D/g, '') })}>ID se jodo</button>
          </div>
        )}
        {gErr && <div className="err">{gErr}</div>}
        {gCamps.length > 0 && (
          <table style={{ marginTop: 12 }}><thead><tr><th>Campaign</th><th>7 din</th><th>Conv.</th><th></th></tr></thead>
            <tbody>{gCamps.map((c) => <tr key={c.campaign_id}><td>{c.name}<div className="muted">{c.channel}</div></td><td>{inr(c.spend)}</td><td>{c.leads}</td><td><button onClick={() => gToggle(c)}>{c.status === 'ENABLED' ? 'Pause' : 'Enable'}</button></td></tr>)}</tbody></table>
        )}
      </div>
      {err && <div className="err">{err}</div>}
    </div>
  );
}
