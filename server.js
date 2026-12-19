require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const Razorpay = require('razorpay');
const admin = require('firebase-admin');
const { nanoid } = require('nanoid');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const PRICE_INR = Number(process.env.GIFT_PRICE_INR || 149);
const PRICE_PAISE = PRICE_INR * 100;
const TTL_DAYS = Number(process.env.GIFT_TTL_DAYS || 90);

// ---------------------------------------------------------
// 1. FIREBASE ADMIN INIT (Firestore + Cloud Storage)
// ---------------------------------------------------------
let db = null;
let bucket = null;
const memoryStore = new Map(); // Local fallback when Firebase env is not set yet

if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON && !process.env.FIREBASE_SERVICE_ACCOUNT_JSON.includes('"heartlygift-prod"')) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET
  });
  db = admin.firestore();
    bucket = process.env.FIREBASE_STORAGE_BUCKET ? admin.storage().bucket() : null;
  
  console.log('[HeartlyGift] Connected to Firebase Firestore & Storage');
} else {
  console.log('[HeartlyGift] Running with in-memory fallback store (set FIREBASE_SERVICE_ACCOUNT_JSON for production)');
}

// ---------------------------------------------------------
// 2. RAZORPAY INIT (₹149 UPI Orders)
// ---------------------------------------------------------
const razorpay = (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
  ? new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    })
  : null;

// Raw body needed for Razorpay webhook signature verification
app.use('/api/webhook/razorpay', express.raw({ type: 'application/json' }));
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------
// HELPERS: Storage & Media Upload
// ---------------------------------------------------------
async function uploadBase64Photo(slug, index, dataUri) {
  if (!bucket || !dataUri || !dataUri.startsWith('data:image/')) {
    return dataUri;
  }
  const match = dataUri.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return dataUri;
  const mime = match[1];
  const ext = mime.split('/')[1] || 'jpg';
  const buffer = Buffer.from(match[2], 'base64');
  const filePath = `gifts/${slug}/photo_${index}.${ext}`;
  const file = bucket.file(filePath);

  await file.save(buffer, {
    metadata: { contentType: mime, cacheControl: 'public, max-age=31536000' }
  });
  await file.makePublic();
  return `https://storage.googleapis.com/${bucket.name}/${filePath}`;
}

async function saveGiftRecord(slug, record) {
  if (db) {
    await db.collection('gifts').doc(slug).set(record, { merge: true });
  } else {
    memoryStore.set(slug, { ...(memoryStore.get(slug) || {}), ...record });
  }
}

async function getGiftRecord(slug) {
  if (db) {
    const snap = await db.collection('gifts').doc(slug).get();
    return snap.exists ? snap.data() : null;
  }
  return memoryStore.get(slug) || null;
}

// ---------------------------------------------------------
// API 1: Create Draft Gift + Razorpay ₹149 UPI Order
// ---------------------------------------------------------
app.post('/api/create-order', async (req, res) => {
  try {
    const { giftData, whatsapp } = req.body || {};
    if (!giftData || !giftData.recipient || !giftData.occasion) {
      return res.status(400).json({ error: 'Missing required gift details.' });
    }

    const cleanName = String(giftData.recipient).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'gift';
    const slug = `${cleanName}-${giftData.occasion}-${nanoid(6).toLowerCase()}`;

    // Upload up to 6 photos to Firebase Storage (or keep inline in dev)
    const rawPhotos = Array.isArray(giftData.photos) ? giftData.photos.slice(0, 6) : [];
    const uploadedPhotos = [];
    for (let i = 0; i < rawPhotos.length; i++) {
      const url = await uploadBase64Photo(slug, i, rawPhotos[i].src);
      uploadedPhotos.push({ id: rawPhotos[i].id || `p${i}`, src: url, caption: String(rawPhotos[i].caption || '').slice(0, 120) });
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + TTL_DAYS * 24 * 60 * 60 * 1000);

    let orderId = `order_demo_${nanoid(8)}`;
    if (razorpay) {
      const order = await razorpay.orders.create({
        amount: PRICE_PAISE,
        currency: 'INR',
        receipt: slug,
        notes: { slug, occasion: giftData.occasion, whatsapp: whatsapp || '' }
      });
      orderId = order.id;
    }

    await saveGiftRecord(slug, {
      slug,
      status: 'pending_payment',
      orderId,
      amountInr: PRICE_INR,
      whatsapp: whatsapp || '',
      giftData: {
        ...giftData,
        photos: uploadedPhotos
      },
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString()
    });

    res.json({
      slug,
      orderId,
      amount: PRICE_PAISE,
      currency: 'INR',
      keyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_demo'
    });
  } catch (err) {
    console.error('[create-order]', err);
    res.status(500).json({ error: 'Could not create order. Please retry.' });
  }
});

// ---------------------------------------------------------
// API 2: Verify Razorpay Payment Signature & Unlock Link
// ---------------------------------------------------------
app.post('/api/verify-payment', async (req, res) => {
  try {
    const { slug, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    if (!slug || !razorpay_order_id || !razorpay_payment_id) {
      return res.status(400).json({ error: 'Missing payment verification fields.' });
    }

    if (process.env.RAZORPAY_KEY_SECRET) {
      const expected = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');

      if (expected !== razorpay_signature) {
        return res.status(400).json({ error: 'Invalid payment signature.' });
      }
    }

    await saveGiftRecord(slug, {
      status: 'paid',
      paymentId: razorpay_payment_id,
      paidAt: new Date().toISOString()
    });

    res.json({
      ok: true,
      slug,
      shareUrl: `${BASE_URL}/g/${slug}`
    });
  } catch (err) {
    console.error('[verify-payment]', err);
    res.status(500).json({ error: 'Verification failed.' });
  }
});

// ---------------------------------------------------------
// API 3: Razorpay Webhook (Handles Delayed UPI Confirmations)
// ---------------------------------------------------------
app.post('/api/webhook/razorpay', async (req, res) => {
  try {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (secret) {
      const signature = req.headers['x-razorpay-signature'];
      const digest = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
      if (digest !== signature) {
        return res.status(400).send('Invalid webhook signature');
      }
    }
    const event = JSON.parse(req.body.toString('utf8'));
    if (event.event === 'payment.captured') {
      const payment = event.payload.payment.entity;
      const slug = payment.notes && payment.notes.slug;
      if (slug) {
        await saveGiftRecord(slug, {
          status: 'paid',
          paymentId: payment.id,
          paidAt: new Date().toISOString()
        });
      }
    }
    res.json({ received: true });
  } catch (err) {
    console.error('[webhook]', err);
    res.status(400).send('Webhook error');
  }
});

// ---------------------------------------------------------
// API 4: Fetch Paid Gift by Slug (Enforces 90-Day Expiry)
// ---------------------------------------------------------
app.get('/api/gifts/:slug', async (req, res) => {
  try {
    const record = await getGiftRecord(req.params.slug);
    if (!record || record.status !== 'paid') {
      return res.status(404).json({ error: 'Gift not found or not unlocked yet.' });
    }
    if (new Date(record.expiresAt).getTime() < Date.now()) {
      return res.status(410).json({ error: 'This HeartlyGift link expired after 90 days.' });
    }
    res.json({
      slug: record.slug,
      expiresAt: record.expiresAt,
      giftData: record.giftData
    });
  } catch (err) {
    console.error('[get-gift]', err);
    res.status(500).json({ error: 'Could not load gift.' });
  }
});

// ---------------------------------------------------------
// ROUTE: Public Shareable Gift Link (/g/:slug)
// ---------------------------------------------------------
app.get('/g/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/health', (req, res) => res.json({ status: 'ok', brand: 'HeartlyGift', priceInr: PRICE_INR }));

app.listen(PORT, () => {
  console.log(`[HeartlyGift] Live on ${BASE_URL} (₹${PRICE_INR} flat · ${TTL_DAYS}-day links)`);
});
