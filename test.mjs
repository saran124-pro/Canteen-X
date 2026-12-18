import 'dotenv/config';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const STAFF_PASSWORD = process.env.STAFF_PASSWORD;
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✅ ${name}`);
  } catch (err) {
    console.error(`❌ ${name}\n   → ${err.message}`);
    process.exitCode = 1;
  }
}

const email = `test.${Date.now()}@canteenx.test`;
const password = 'password123';
let studentToken = '';
let studentId = '';
let staffKey = '';
let testItem = null;
let toggledSoldOut = false;
const createdTokens = [];

try {
  await test('1. GET /menu returns available food items', async () => {
    const { status, data } = await api('/menu');
    assert.equal(status, 200);
    assert(Array.isArray(data) && data.length > 0, 'Menu must have at least 1 item');
    testItem = data.find(m => m.available);
    assert(testItem, 'Need at least 1 available item in menu to run tests');
  });

  await test('2. Protected routes block unauthenticated requests (401)', async () => {
    assert.equal((await api('/orders')).status, 401);
    assert.equal((await api('/students/orders')).status, 401);
    assert.equal((await api('/orders', { method: 'POST', body: { cart: { 1: 1 } } })).status, 401);
  });

  await test('3. Student registration validates input & prevents duplicates', async () => {
    const bad = await api('/students/register', {
      method: 'POST',
      body: { name: 'Test', email, password: '123' }
    });
    assert.equal(bad.status, 400);

    const ok = await api('/students/register', {
      method: 'POST',
      body: { name: 'Test Student', email, password }
    });
    assert.equal(ok.status, 201);
    studentId = ok.data.student.id;

    const dup = await api('/students/register', {
      method: 'POST',
      body: { name: 'Test Student', email, password }
    });
    assert.equal(dup.status, 409);
  });

  await test('4. Student login rejects wrong password & issues JWT for valid login', async () => {
    const bad = await api('/students/login', {
      method: 'POST',
      body: { email, password: 'wrongpassword' }
    });
    assert.equal(bad.status, 401);

    const ok = await api('/students/login', {
      method: 'POST',
      body: { email, password }
    });
    assert.equal(ok.status, 200);
    assert(ok.data.token, 'Expected JWT token');
    studentToken = `Bearer ${ok.data.token}`;
  });

  await test('5. Staff login rejects wrong password & accepts STAFF_PASSWORD', async () => {
    const bad = await api('/staff/login', { method: 'POST', body: { password: 'wrong' } });
    assert.equal(bad.status, 401);

    const ok = await api('/staff/login', { method: 'POST', body: { password: STAFF_PASSWORD } });
    assert.equal(ok.status, 200);
    assert(ok.data.key, 'Expected staff key');
    staffKey = ok.data.key;
  });

  await test('6. Sold-out items cannot be ordered by students', async () => {
    const off = await api(`/staff/menu/${testItem.id}/availability`, {
      method: 'PATCH',
      token: staffKey,
      body: { available: false }
    });
    assert.equal(off.status, 200);
    toggledSoldOut = true;

    const blocked = await api('/orders', {
      method: 'POST',
      token: studentToken,
      body: { cart: { [testItem.id]: 1 }, payment: 'Paid online' }
    });
    assert.equal(blocked.status, 400);

    const on = await api(`/staff/menu/${testItem.id}/availability`, {
      method: 'PATCH',
      token: staffKey,
      body: { available: true }
    });
    assert.equal(on.status, 200);
    toggledSoldOut = false;
  });

  let order1;
  await test('7. Order creation computes server total & generates 4-digit pickup PIN', async () => {
    const res = await api('/orders', {
      method: 'POST',
      token: studentToken,
      body: { cart: { [testItem.id]: 2 }, payment: 'Paid online' }
    });
    assert.equal(res.status, 201);
    order1 = res.data;
    createdTokens.push(order1.token);

    assert.equal(order1.total, testItem.price * 2);
    assert.equal(order1.status, 'New');
    assert.match(String(order1.pickup_pin), /^\d{4}$/, 'Pickup PIN must be 4 digits');
  });

  await test('8. Student can track order & view it in My Orders history', async () => {
    const track = await api(`/orders/${order1.token}`, { token: studentToken });
    assert.equal(track.status, 200);
    assert.equal(track.data.pickup_pin, order1.pickup_pin);

    const history = await api('/students/orders', { token: studentToken });
    assert.equal(history.status, 200);
    assert(history.data.some(o => o.token === order1.token), 'Order missing from My Orders');
  });

  await test('9. Staff order list does NOT leak student pickup PIN', async () => {
    const list = await api('/orders', { token: staffKey });
    assert.equal(list.status, 200);
    const found = list.data.find(o => o.token === order1.token);
    assert(found, 'Order missing from staff list');
    assert.equal(found.pickup_pin, undefined, 'Staff endpoint must not expose pickup_pin');
  });

  await test('10. Staff workflow + 4-digit PIN verification blocks wrong PIN & accepts right PIN', async () => {
    assert.equal(
      (await api(`/orders/${order1.token}`, { method: 'PATCH', token: staffKey, body: { status: 'Preparing' } })).status,
      200
    );
    assert.equal(
      (await api(`/orders/${order1.token}`, { method: 'PATCH', token: staffKey, body: { status: 'Ready' } })).status,
      200
    );

    const missingPin = await api(`/orders/${order1.token}`, {
      method: 'PATCH',
      token: staffKey,
      body: { status: 'Collected', pin: '' }
    });
    assert.equal(missingPin.status, 400);

    const wrongPin = order1.pickup_pin === '0000' ? '1111' : '0000';
    const badPin = await api(`/orders/${order1.token}`, {
      method: 'PATCH',
      token: staffKey,
      body: { status: 'Collected', pin: wrongPin }
    });
    assert.equal(badPin.status, 400);

    const goodPin = await api(`/orders/${order1.token}`, {
      method: 'PATCH',
      token: staffKey,
      body: { status: 'Collected', pin: order1.pickup_pin }
    });
    assert.equal(goodPin.status, 200);
    assert.equal(goodPin.data.status, 'Collected');
  });

  await test('11. Rejected orders work & are excluded from Collected revenue', async () => {
    const res = await api('/orders', {
      method: 'POST',
      token: studentToken,
      body: { cart: { [testItem.id]: 1 }, payment: 'Paid online' }
    });
    assert.equal(res.status, 201);
    const order2 = res.data;
    createdTokens.push(order2.token);

    const rej = await api(`/orders/${order2.token}`, {
      method: 'PATCH',
      token: staffKey,
      body: { status: 'Rejected' }
    });
    assert.equal(rej.status, 200);
    assert.equal(rej.data.status, 'Rejected');

    const all = await api('/orders', { token: staffKey });
    const ourOrders = all.data.filter(o => createdTokens.includes(o.token));
    const rev = ourOrders.filter(o => o.status === 'Collected').reduce((s, o) => s + o.total, 0);
    assert.equal(rev, order1.total, 'Rejected order must not count toward revenue');
  });
} finally {
  if (toggledSoldOut && testItem) {
    await supabase.from('menu').update({ available: true }).eq('id', testItem.id);
  }
  if (createdTokens.length) {
    await supabase.from('orders').delete().in('token', createdTokens);
  }
  if (studentId) {
    await supabase.from('students').delete().eq('id', studentId);
  }
  console.log(`\n🧹 Test data cleaned up. Passed ${passed}/11 test groups.`);
}