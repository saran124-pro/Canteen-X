import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';

const {
  PORT = 3000,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  JWT_SECRET,
  STAFF_PASSWORD,
  ADMIN_PASSWORD
} = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !JWT_SECRET || !STAFF_PASSWORD) {
  console.error('❌ Missing required environment variables in .env');
  process.exit(1);
}

const MANAGER_PASSWORD = ADMIN_PASSWORD || STAFF_PASSWORD;
const MENU_BUCKET = 'menu-images';
const MAX_IMG_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const requireRole = (...roles) => (req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (!roles.includes(payload.role)) return res.status(401).json({ error: 'Forbidden' });
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};

async function ensureMenuBucket() {
  const { error: getErr } = await supabase.storage.getBucket(MENU_BUCKET);
  if (!getErr) return;
  const { error: createErr } = await supabase.storage.createBucket(MENU_BUCKET, {
    public: true,
    fileSizeLimit: MAX_IMG_BYTES,
    allowedMimeTypes: ALLOWED_MIME
  });
  if (createErr && !String(createErr.message).toLowerCase().includes('already exists')) {
    throw createErr;
  }
}

// 1. Public Menu
app.get('/menu', async (req, res) => {
  const { data, error } = await supabase.from('menu').select('*').order('id');
  if (error) {
    console.error('MENU ERROR:', error);
    return res.status(500).json({ error: error.message });
  }
  res.json(data);
});

// 2. Student Auth
app.post('/students/register', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!name || !email || password.length < 6) {
    return res.status(400).json({ error: 'Valid name, email, and 6+ char password required' });
  }

  const password_hash = await bcrypt.hash(password, 10);
  const { data, error } = await supabase
    .from('students')
    .insert({ name, email, password_hash })
    .select('id, name, email')
    .single();

  if (error?.code === '23505') return res.status(409).json({ error: 'Email already registered' });
  if (error) return res.status(500).json({ error: error.message });

  res.status(201).json({ student: data });
});

app.post('/students/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  const { data: student, error } = await supabase
    .from('students')
    .select('id, name, email, password_hash')
    .eq('email', email)
    .single();

  if (error || !student || !(await bcrypt.compare(password, student.password_hash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const token = jwt.sign({ id: student.id, name: student.name, role: 'student' }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, student: { id: student.id, name: student.name, email: student.email } });
});

// 3. Student Orders + History
app.post('/orders', requireRole('student'), async (req, res) => {
  const { cart, payment, note } = req.body || {};
  if (!cart || typeof cart !== 'object' || Array.isArray(cart)) {
    return res.status(400).json({ error: 'Invalid cart' });
  }

  const entries = Object.entries(cart)
    .map(([id, qty]) => [Number(id), Number(qty)])
    .filter(([id, qty]) => Number.isInteger(id) && Number.isInteger(qty) && qty > 0);

  if (!entries.length) return res.status(400).json({ error: 'Cart is empty' });

  const { data: items, error: menuErr } = await supabase
    .from('menu')
    .select('id, name, price, available')
    .in('id', entries.map(([id]) => id));

  if (menuErr) return res.status(500).json({ error: menuErr.message });

  let total = 0;
  const cleanCart = {};
  for (const [id, qty] of entries) {
    const item = items.find(m => m.id === id);
    if (!item) return res.status(400).json({ error: 'Unknown menu item' });
    if (!item.available) return res.status(400).json({ error: `${item.name} is sold out` });
    total += item.price * qty;
    cleanCart[id] = qty;
  }

  const pickup_pin = String(crypto.randomInt(1000, 10000));
  const cleanNote = String(note || '').trim().slice(0, 120);

  const { data: order, error } = await supabase
    .from('orders')
    .insert({
      student_id: req.user.id,
      cart: cleanCart,
      payment: String(payment || 'Paid online').slice(0, 50),
      note: cleanNote,
      total,
      status: 'New',
      pickup_pin
    })
    .select('token, cart, payment, note, total, status, pickup_pin, created_at')
    .single();

  if (error) {
    console.error('CREATE ORDER ERROR:', error);
    return res.status(500).json({ error: error.message });
  }
  res.status(201).json(order);
});

app.get('/students/orders', requireRole('student'), async (req, res) => {
  const { data, error } = await supabase
    .from('orders')
    .select('token, cart, payment, note, total, status, pickup_pin, created_at')
    .eq('student_id', req.user.id)
    .order('created_at', { ascending: false })
    .limit(20);

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.get('/orders/:token', requireRole('student'), async (req, res) => {
  const token = Number(req.params.token);
  if (!Number.isInteger(token) || token <= 0) return res.status(404).json({ error: 'Order not found' });

  const { data, error } = await supabase
    .from('orders')
    .select('token, cart, payment, note, total, status, pickup_pin, created_at')
    .eq('token', token)
    .eq('student_id', req.user.id)
    .single();

  if (error || !data) return res.status(404).json({ error: 'Order not found' });
  res.json(data);
});

// 4. Staff Auth & Operations
app.post('/staff/login', (req, res) => {
  if (req.body?.password !== STAFF_PASSWORD) {
    return res.status(401).json({ error: 'Wrong password' });
  }
  const key = jwt.sign({ role: 'staff' }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ key });
});

app.get('/orders', requireRole('staff', 'admin'), async (req, res) => {
  const { data, error } = await supabase
    .from('orders')
    .select('token, cart, payment, note, total, status, created_at')
    .order('created_at', { ascending: false });

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.patch('/orders/:token', requireRole('staff'), async (req, res) => {
  const token = Number(req.params.token);
  const { status, pin } = req.body || {};
  const VALID = ['New', 'Preparing', 'Ready', 'Collected', 'Rejected'];

  if (!VALID.includes(status)) return res.status(400).json({ error: 'Invalid status' });

  const { data: existing, error: findErr } = await supabase
    .from('orders')
    .select('token, status, pickup_pin')
    .eq('token', token)
    .single();

  if (findErr || !existing) return res.status(404).json({ error: 'Order not found' });

  if (status === 'Collected' && existing.pickup_pin) {
    const entered = String(pin || '').trim();
    if (!entered) return res.status(400).json({ error: 'Enter the 4-digit pickup PIN' });
    if (entered !== existing.pickup_pin) return res.status(400).json({ error: 'Incorrect pickup PIN' });
  }

  const { data, error } = await supabase
    .from('orders')
    .update({ status })
    .eq('token', token)
    .select('token, cart, payment, note, total, status, created_at')
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.patch('/staff/menu/:foodId/availability', requireRole('staff', 'admin'), async (req, res) => {
  const id = Number(req.params.foodId);
  const available = Boolean(req.body?.available);

  const { data, error } = await supabase
    .from('menu')
    .update({ available })
    .eq('id', id)
    .select('*')
    .single();

  if (error || !data) return res.status(404).json({ error: 'Food item not found' });
  res.json(data);
});

// 5. Admin / Manager Auth, Image Upload (5MB) & Menu CRUD
app.post('/admin/login', (req, res) => {
  if (req.body?.password !== MANAGER_PASSWORD) {
    return res.status(401).json({ error: 'Wrong password' });
  }
  const key = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ key });
});

app.post(
  '/admin/upload',
  requireRole('admin'),
  express.raw({ type: ALLOWED_MIME, limit: '5mb' }),
  async (req, res) => {
    try {
      const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_MIME.includes(contentType)) {
        return res.status(400).json({ error: 'Only JPG, PNG, WebP, or GIF images are allowed' });
      }
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'Empty image file' });
      }
      if (req.body.length > MAX_IMG_BYTES) {
        return res.status(413).json({ error: 'Image must be 5 MB or smaller' });
      }

      await ensureMenuBucket();
      const ext = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1];
      const fileName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;

      const { error: upErr } = await supabase.storage
        .from(MENU_BUCKET)
        .upload(fileName, req.body, { contentType, upsert: false });

      if (upErr) return res.status(500).json({ error: upErr.message });

      const { data: pub } = supabase.storage.from(MENU_BUCKET).getPublicUrl(fileName);
      res.status(201).json({ url: pub.publicUrl });
    } catch (err) {
      console.error('UPLOAD ERROR:', err);
      res.status(500).json({ error: err.message || 'Upload failed' });
    }
  }
);

app.post('/admin/menu', requireRole('admin'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const price = Number(req.body?.price);
  const type = String(req.body?.type || '').trim();
  const image = String(req.body?.image || '').trim();
  const available = req.body?.available !== false;
  const is_veg = req.body?.is_veg !== false;

  if (!name || !type || !Number.isInteger(price) || price <= 0) {
    return res.status(400).json({ error: 'Valid name, category, and whole-number price > 0 required' });
  }

  const { data, error } = await supabase
    .from('menu')
    .insert({ name, price, type, image, available, is_veg })
    .select('*')
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json(data);
});

app.patch('/admin/menu/:id', requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  const name = String(req.body?.name || '').trim();
  const price = Number(req.body?.price);
  const type = String(req.body?.type || '').trim();
  const image = String(req.body?.image || '').trim();
  const available = Boolean(req.body?.available);
  const is_veg = Boolean(req.body?.is_veg);

  if (!Number.isInteger(id) || !name || !type || !Number.isInteger(price) || price <= 0) {
    return res.status(400).json({ error: 'Valid item ID, name, category, and price > 0 required' });
  }

  const { data, error } = await supabase
    .from('menu')
    .update({ name, price, type, image, available, is_veg })
    .eq('id', id)
    .select('*')
    .single();

  if (error || !data) return res.status(404).json({ error: 'Food item not found' });
  res.json(data);
});

app.delete('/admin/menu/:id', requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid item ID' });

  const { data: existing } = await supabase.from('menu').select('image').eq('id', id).single();
  const { error } = await supabase.from('menu').delete().eq('id', id);
  if (error) return res.status(500).json({ error: error.message });

  if (existing?.image?.includes(`/storage/v1/object/public/${MENU_BUCKET}/`)) {
    const fileName = existing.image.split(`/${MENU_BUCKET}/`)[1];
    if (fileName) await supabase.storage.from(MENU_BUCKET).remove([fileName]).catch(() => {});
  }

  res.json({ ok: true });
});

app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Image must be 5 MB or smaller' });
  }
  next(err);
});

if (!process.env.VERCEL) {
  app.listen(PORT, async () => {
    console.log(`CanteenX running at http://localhost:${PORT}`);
    const [menuCheck, orderCheck] = await Promise.all([
      supabase.from('menu').select('id, is_veg').limit(1),
      supabase.from('orders').select('token, note').limit(1)
    ]);
    if (menuCheck.error || orderCheck.error) {
      console.error('⚠️ Run the SQL migration for menu.is_veg / orders.note:', menuCheck.error || orderCheck.error);
    } else {
      console.log(`✅ Supabase connected! Menu items: ${menuCheck.data.length > 0 ? 'Yes' : 'No'}`);
    }
  });
}

export default app;