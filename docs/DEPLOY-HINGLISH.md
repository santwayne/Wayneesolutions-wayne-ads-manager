# Ads Manager (Loopdesk "Ads Manager") — Deployment guide (Hinglish)

Repo: `santwayne/Wayneesolutions-wayne-ads-manager` · Branch: `main`
Frontend: https://ads.wayneesolutions.com · API: https://ads-api.wayneesolutions.com
Server: Ubuntu, code `~/wayne-ads-manager`, PM2 apps `wayne-ads-api` aur `wayne-ads-worker`, frontend `/var/www/wayne-ads/` se nginx.
(Server ka path ya PM2 naam alag ho to `pm2 ls` aur `ls ~` se dekh lo.)

---

## 1. Deploy (har baar)

```bash
cd ~/wayne-ads-manager
git pull origin main

cd backend
npm ci
npm run migrate
pm2 restart wayne-ads-api --update-env
pm2 restart wayne-ads-worker --update-env

cd ../frontend
npm ci
VITE_API_URL=https://ads-api.wayneesolutions.com npm run build
sudo rsync -a --delete dist/ /var/www/wayne-ads/
```

Check: `pm2 status` me dono "online", `pm2 logs wayne-ads-api --lines 50 --nostream` me laal error nahi.

## 2. Is release (9 Dec 2026) me kya hai

- Header me **Settings** ab hamesha dikhta hai: pages ki line ab neeche wrap hoti hai (pehle Settings right side se bahar chhup jaata tha), aur right side me business name ke paas bhi "Settings" link hai.
- Google Ads connect theek kiya:
  - Server pe Google keys nahi hain to Settings pe saaf likha aata hai kaunsi key missing hai (pehle Google ka toota page khulta tha).
  - Google se wapas aane pe Settings pe "connect ho gaya" ya error ka asli reason dikhta hai.
  - Owner ke saath Wayne team (agency) bhi connect kar sakti hai (pehle sirf business owner ko button dikhta tha).
  - Account list me naam dikhte hain, aur manager (MCC) account ke andar wale client accounts bhi; unhe sahi `login-customer-id` ke saath joda jaata hai.
  - Customer ID haath se daal ke bhi jod sakte ho (123-456-7890).

## 3. Google Ads ek baar set karna (server pe) — iske bina connect kabhi nahi hoga

`backend/.env` me ye chaaron bharo, phir `pm2 restart wayne-ads-api --update-env`:

```
GOOGLE_ADS_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
GOOGLE_ADS_CLIENT_SECRET=xxxxxxxx
GOOGLE_ADS_DEVELOPER_TOKEN=xxxxxxxx
GOOGLE_ADS_API_VERSION=v26
```

1. **Google Cloud Console** → project → APIs & Services → Library → **Google Ads API** Enable.
2. OAuth consent screen: app ka naam, support email; scope `.../auth/adwords`. App "Testing" me hai to apni Gmail "Test users" me add karo (warna "access blocked").
3. Credentials → Create OAuth client ID → **Web application** → Authorized redirect URI bilkul ye:
   `https://ads-api.wayneesolutions.com/google/callback`
   (Settings page pe bhi yahi URI likha aata hai jab keys missing hon.) Client ID aur Secret `.env` me.
4. **Developer token**: Google Ads ke **manager (MCC)** account me → Tools → API Center. Naya token "Test" level ka hota hai — wo sirf test accounts pe chalta hai. Asli client accounts ke liye **Basic access** apply karna padega (Google 1–3 din leta hai).
5. `.env` me `PUBLIC_BASE_URL=https://ads-api.wayneesolutions.com` aur `APP_URL=https://ads.wayneesolutions.com` sahi hon.

## 4. Connect karne ke steps (client ya Wayne team)

1. Ads Manager → business → **Settings** → Google Ads card → "Google Ads connect karo".
2. Wo Gmail chuno jiske paas Google Ads account (ya MCC) ka access hai → Allow.
3. Wapas aake "Account chuno" → sahi account ke saamne "Jodo".
4. Error aaye to message padho (jaise "Google pe permission nahi di gayi", "refresh token nahi diya" → myaccount.google.com/permissions se app hata ke dobara connect karo).

## 5. Rollback

```bash
cd ~/wayne-ads-manager && git log --oneline -5 && git checkout <pichla-commit>
# phir section 1 ke backend + frontend steps; baad me: git checkout main
```
