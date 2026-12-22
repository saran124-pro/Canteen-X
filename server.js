import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';

const { PORT = 3000, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, JWT_SECRET, STAFF_PASSWORD } = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !JWT_SECRET || !STAFF_PASSWORD) {
  console.error('❌ Missing required environment variables in .env');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const requireRole = role => (req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== role) return res.status(401).json({ error: 'Forbidden' });
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};

// 1. Public Menu (if you added sort_order column, add .order('sort_order') before .order('id'))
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
  if (error) {
    console.error('REGISTER ERROR:', error);
    return res.status(500).json({ error: error.message });
  }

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
  const { cart, payment } = req.body || {};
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

  const { data: order, error } = await supabase
    .from('orders')
    .insert({
      student_id: req.user.id,
      cart: cleanCart,
      payment: String(payment || 'Paid online').slice(0, 50),
      total,
      status: 'New',
      pickup_pin
    })
    .select('token, cart, payment, total, status, pickup_pin, created_at')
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
    .select('token, cart, payment, total, status, pickup_pin, created_at')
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
    .select('token, cart, payment, total, status, pickup_pin, created_at')
    .eq('token', token)
    .eq('student_id', req.user.id)
    .single();

  if (error || !data) return res.status(404).json({ error: 'Order not found' });
  res.json(data);
});

// 4. Staff Auth & Operations (pickup_pin is never exposed to staff)
app.post('/staff/login', (req, res) => {
  if (req.body?.password !== STAFF_PASSWORD) {
    return res.status(401).json({ error: 'Wrong password' });
  }
  const key = jwt.sign({ role: 'staff' }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ key });
});

app.get('/orders', requireRole('staff'), async (req, res) => {
  const { data, error } = await supabase
    .from('orders')
    .select('token, cart, payment, total, status, created_at')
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
    .select('token, cart, payment, total, status, created_at')
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.patch('/staff/menu/:foodId/availability', requireRole('staff'), async (req, res) => {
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

if (!process.env.VERCEL) {
  app.listen(PORT, async () => {
    console.log(`CanteenX running at http://localhost:${PORT}`);
    const [menuCheck, studentCheck] = await Promise.all([
      supabase.from('menu').select('id').limit(1),
      supabase.from('students').select('id').limit(1)
    ]);
    if (menuCheck.error || studentCheck.error) {
      console.error('❌ Supabase check failed:', menuCheck.error || studentCheck.error);
    } else {
      console.log(`✅ Supabase connected! Menu has items: ${menuCheck.data.length > 0 ? 'Yes' : 'No'}`);
    }
  });
}

export default app;