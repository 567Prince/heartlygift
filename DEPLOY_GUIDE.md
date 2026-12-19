# HeartlyGift (₹149) — Production Deployment Guide

Yeh complete production package hai **HeartlyGift** launch karne ke liye (All 7 occasions + Cloud Storage + Razorpay ₹149 UPI + 90-day auto-expiry links).

## Folder Structure
- `public/index.html` — Complete HeartlyGift frontend (Landing page + 7 Occasion Builders + Interactive Viewer + Razorpay UPI checkout + `/g/:slug` recipient link loader).
- `server.js` — Node.js Express backend (Firebase Firestore + Cloud Storage + Razorpay ₹149 Orders + HMAC signature verification + delayed UPI Webhook).
- `package.json` — Dependencies & start scripts.
- `.env.example` — Template for your API keys.
- `firestore.rules` — Firestore security rules.

## Step 1: Firebase Setup (Database + Photo Storage)
1. [Firebase Console](https://console.firebase.google.com/) par ek naya project banao (`heartlygift-prod`).
2. **Firestore Database** enable karo (Production mode, region `asia-south1` Mumbai for fast Indian loading).
3. **Firestore TTL Policy (90-Day Auto-Delete):** Firestore -> Time-to-live (TTL) -> Collection `gifts`, field `expiresAt` select karo taaki 90 days baad expired gifts auto-delete ho jayein.
4. **Firebase Storage** enable karo aur apna bucket name note karo (e.g. `heartlygift-prod.appspot.com`).
5. **Project Settings -> Service Accounts -> Generate New Private Key** par click karke JSON download karo.

## Step 2: Razorpay Setup (₹149 UPI Payments)
1. [Razorpay Dashboard](https://dashboard.razorpay.com/) par account verify karo (KYC complete hone par Live mode milta hai).
2. **Settings -> API Keys** se `RAZORPAY_KEY_ID` aur `RAZORPAY_KEY_SECRET` copy karo.
3. **Settings -> Webhooks -> Add New Webhook**:
   - URL: `https://heartlygift.in/api/webhook/razorpay`
   - Secret: koi strong secret banao aur `.env` mein `RAZORPAY_WEBHOOK_SECRET` mein daalo.
   - Active Event: `payment.captured` tick karo (yeh delayed UPI payments ko automatically unlock kar deta hai).

## Step 3: Local Test
```bash
npm install
cp .env.example .env
# Apni keys .env mein paste karo (testing ke liye Firebase ke bina bhi memory store par chal jayega)
npm start
```
Browser mein `http://localhost:3000` kholo!

## Step 4: Live Deploy (Render / Railway) + Custom Domain
1. Is folder ko GitHub repo mein push karo.
2. **Render.com** ya **Railway.app** par "New Web Service" banao:
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Environment Variables: `.env` ke saare variables paste karo (`BASE_URL=https://heartlygift.in`).
3. Apna domain (`heartlygift.in`) Cloudflare ya GoDaddy DNS se Render/Railway par point karo—free HTTPS SSL automatically active ho jayega.
