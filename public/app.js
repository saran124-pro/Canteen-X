const API = location.port === '3000' || (!location.port && location.protocol.startsWith('http'))
  ? ''
  : `http://${location.hostname || 'localhost'}:3000`;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
);

const STATUS = {
  New: 'Waiting for the canteen to accept',
  Preparing: 'Your food is being prepared',
  Ready: 'Ready! Collect it at the counter',
  Collected: 'Order collected',
  Rejected: 'Order rejected. Ask at the counter'
};

const STEPS = [
  { key: 'New', label: 'Placed' },
  { key: 'Preparing', label: 'Preparing' },
  { key: 'Ready', label: 'Ready' },
  { key: 'Collected', label: 'Collected' }
];

let MENU = [];
const cart = {};
let filter = 'All';
let search = '';
let vegOnly = false;
let timer = null;
let islandToken = null;

const getToken = () => sessionStorage.getItem('canteenxToken');
const getStudent = () => JSON.parse(sessionStorage.getItem('canteenxStudent') || 'null');
const isVegItem = m => (typeof m.is_veg === 'boolean'
  ? m.is_veg
  : !/chicken|egg|mutton|fish|meat|non-veg/i.test(m.name));

function progressHtml(status) {
  if (status === 'Rejected') {
    return `<div class="progress-rejected">✕ Order Rejected — Please check at the counter</div>`;
  }
  const idx = STEPS.findIndex(s => s.key === status);
  const pct = idx <= 0 ? 0 : (idx / (STEPS.length - 1)) * 100;

  return `
    <div class="order-progress" aria-label="Order progress">
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      <div class="progress-steps">
        ${STEPS.map((s, i) => `
          <div class="progress-step ${i < idx ? 'done' : ''} ${i === idx ? 'current' : ''}">
            <span class="step-dot">${i < idx ? '✓' : i + 1}</span>
            <small>${s.label}</small>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderDynamicIsland(order) {
  const island = $('dynamicIsland');
  if (!order || !['New', 'Preparing', 'Ready'].includes(order.status)) {
    islandToken = null;
    island.hidden = true;
    return;
  }
  islandToken = order.token;
  island.hidden = false;
  island.dataset.status = order.status.toLowerCase();
  const pin = order.pickup_pin ? ` · PIN ${order.pickup_pin}` : '';
  const stateLabel = order.status === 'New' ? 'Placed' : order.status;
  $('islandText').textContent = `Token #${Number(order.token)} · ${stateLabel}${pin}`;
}

function syncNoteChips() {
  const parts = $('orderNote').value.split(',').map(s => s.trim().toLowerCase());
  document.querySelectorAll('.note-chip').forEach(btn => {
    btn.classList.toggle('active', parts.includes(btn.dataset.note.toLowerCase()));
  });
}

function render() {
  $('filters').innerHTML = ['All', ...new Set(MENU.map(m => m.type))]
    .map(t => `<button data-filter="${esc(t)}" aria-pressed="${t === filter}">${esc(t)}</button>`)
    .join('');

  const q = search.trim().toLowerCase();
  const visibleMenu = MENU.filter(m =>
    (filter === 'All' || m.type === filter) &&
    (!vegOnly || isVegItem(m)) &&
    (!q || m.name.toLowerCase().includes(q) || m.type.toLowerCase().includes(q))
  );

  $('menu').innerHTML = visibleMenu.map(m => {
    const veg = isVegItem(m);
    return `
      <li class="food card">
        <img src="${esc(m.image)}" alt="" loading="lazy" onerror="this.remove()">
        <div class="row">
          <div>
            <h3 class="food-title">
              <span class="diet-icon ${veg ? 'diet-veg' : 'diet-nonveg'}" title="${veg ? 'Veg' : 'Non-Veg'}"></span>
              ${esc(m.name)}
            </h3>
            <p>₹${Number(m.price)}</p>
            <small class="${m.available ? 'available' : 'sold-out'}">
              ${m.available ? '● Available' : '● Sold Out'}
            </small>
          </div>
          <button data-add="${m.id}" aria-label="Add ${esc(m.name)}" ${m.available ? '' : 'disabled'}>
            ${m.available ? 'Add' : 'Sold Out'}
          </button>
        </div>
      </li>
    `;
  }).join('') || '<li class="empty-history card">No matching food items found.</li>';

  const chosen = MENU.filter(m => cart[m.id]);
  const hasSoldOut = chosen.some(m => !m.available);

  $('items').innerHTML = chosen.map(m => `
    <li class="row">
      <span>${esc(m.name)} × ${cart[m.id]} ${m.available ? '' : '<small class="sold-out">(Sold Out)</small>'}</span>
      <span>
        <button data-remove="${m.id}" aria-label="Remove one ${esc(m.name)}">−</button>
        <button data-add="${m.id}" aria-label="Add one ${esc(m.name)}" ${m.available ? '' : 'disabled'}>+</button>
      </span>
    </li>
  `).join('') || '<li>Add food from the menu.</li>';

  const count = chosen.reduce((n, m) => n + cart[m.id], 0);
  const total = chosen.reduce((n, m) => n + m.price * cart[m.id], 0);
  const loggedIn = Boolean(getToken() && getStudent());

  $('total').textContent = `₹${total}`;
  $('place').disabled = !count || !loggedIn || hasSoldOut;
  $('place').textContent = !loggedIn ? 'Login to order' : hasSoldOut ? 'Remove sold-out item' : 'Place order';
  $('bar').hidden = !count;
  $('bar').textContent = `View order (${count}) · ₹${total}`;
}

$('searchInput').addEventListener('input', e => {
  search = e.target.value;
  render();
});

$('vegToggle').addEventListener('click', () => {
  vegOnly = !vegOnly;
  $('vegToggle').setAttribute('aria-pressed', String(vegOnly));
  render();
});

$('orderNote').addEventListener('input', syncNoteChips);

$('dynamicIsland').addEventListener('click', () => {
  if (!islandToken) return;
  track(islandToken);
  $('tracking').scrollIntoView({ behavior: 'smooth' });
});

document.addEventListener('click', e => {
  const { add, remove, filter: f, trackToken, note } = e.target.dataset;
  if (add) {
    const item = MENU.find(m => m.id === Number(add));
    if (item?.available) cart[add] = (cart[add] || 0) + 1;
  }
  if (remove && --cart[remove] <= 0) delete cart[remove];
  if (f) filter = f;
  if (add || remove || f) render();

  if (note) {
    const parts = $('orderNote').value.split(',').map(s => s.trim()).filter(Boolean);
    const idx = parts.findIndex(p => p.toLowerCase() === note.toLowerCase());
    if (idx >= 0) parts.splice(idx, 1);
    else parts.push(note);
    $('orderNote').value = parts.join(', ').slice(0, 120);
    syncNoteChips();
  }

  if (trackToken) {
    track(Number(trackToken));
    $('tracking').scrollIntoView({ behavior: 'smooth' });
  }
});

function showMessage(html) {
  $('token').hidden = false;
  $('token').innerHTML = html;
}

const pinHtml = order => order.pickup_pin
  ? `<div class="pin-badge">Pickup PIN: <strong>${esc(order.pickup_pin)}</strong></div>`
  : '';

const noteHtml = order => order.note
  ? `<div class="order-note">Note: <strong>${esc(order.note)}</strong></div>`
  : '';

function showOrder(order) {
  const statusText = STATUS[order.status] || order.status;
  showMessage(`Your token <b>#${Number(order.token)}</b>${pinHtml(order)}${noteHtml(order)}<p>${esc(order.payment)} · ₹${Number(order.total)}</p><p><strong>${esc(statusText)}</strong></p>`);
}

function showTrackingMessage(msg) {
  $('trackingResult').hidden = false;
  $('trackingResult').textContent = msg;
}

function showTrackingOrder(order) {
  const statusText = STATUS[order.status] || order.status;
  $('trackingResult').hidden = false;
  $('trackingResult').innerHTML = `
    <h3>Token #${Number(order.token)}</h3>
    ${progressHtml(order.status)}
    ${pinHtml(order)}
    ${noteHtml(order)}
    <p>${esc(order.payment)} · Total: <strong>₹${Number(order.total)}</strong></p>
    <p class="muted">${esc(statusText)}</p>
  `;
}

async function loadMyOrders() {
  const token = getToken();
  if (!token) {
    $('myOrdersSection').hidden = true;
    return renderDynamicIsland(null);
  }

  try {
    const res = await fetch(`${API}/students/orders`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return;

    const orders = await res.json();
    const activeOrder = orders.find(o => ['New', 'Preparing', 'Ready'].includes(o.status));
    renderDynamicIsland(activeOrder);

    $('myOrdersSection').hidden = false;
    $('myOrdersCount').textContent = `${orders.length} ORDERS`;

    $('myOrdersList').innerHTML = orders.map(o => {
      const items = Object.entries(o.cart).map(([id, qty]) => {
        const food = MENU.find(m => m.id === Number(id));
        return `<p>${esc(food ? food.name : `Item #${id}`)} × ${Number(qty)}</p>`;
      }).join('');
      const active = ['New', 'Preparing', 'Ready'].includes(o.status);
      const date = o.created_at ? new Date(o.created_at).toLocaleString() : '';

      return `
        <div class="past-order-card">
          <div class="order-card-header">
            <h3>Token #${Number(o.token)}</h3>
            <span class="order-status status-${o.status.toLowerCase()}">${esc(o.status)}</span>
          </div>
          <div class="order-items">${items}</div>
          ${noteHtml(o)}
          ${active && o.pickup_pin ? pinHtml(o) : ''}
          <div class="order-payment">
            <strong>₹${Number(o.total)}</strong>
            <span>${esc(o.payment)}</span>
          </div>
          <div class="row">
            <small class="muted">${esc(date)}</small>
            ${active ? `<button type="button" class="btn-sm" data-track-token="${o.token}">Track</button>` : ''}
          </div>
        </div>
      `;
    }).join('') || '<p class="empty-history">No orders placed yet.</p>';
  } catch { /* ignore background error */ }
}

async function updateTracking(token) {
  const loginToken = getToken();
  if (!loginToken) {
    clearInterval(timer);
    return showTrackingMessage('Please log in to track your order.');
  }
  try {
    const res = await fetch(`${API}/orders/${token}`, {
      headers: { Authorization: `Bearer ${loginToken}` }
    });
    if (res.status === 401) {
      clearInterval(timer);
      return showTrackingMessage('Session expired. Please log in again.');
    }
    if (res.status === 404) {
      clearInterval(timer);
      if (localStorage.getItem('canteenxLastToken') === String(token)) {
        localStorage.removeItem('canteenxLastToken');
      }
      return showTrackingMessage('Order not found. Please check your token number.');
    }
    if (!res.ok) return showTrackingMessage('Unable to track order. Try again.');

    const order = await res.json();
    showOrder(order);
    showTrackingOrder(order);
    renderDynamicIsland(order);
    loadMyOrders();
    if (['Collected', 'Rejected'].includes(order.status)) clearInterval(timer);
  } catch {
    showTrackingMessage('Server connection failed. Retrying...');
  }
}

function track(token) {
  clearInterval(timer);
  localStorage.setItem('canteenxLastToken', token);
  $('trackToken').value = token;
  updateTracking(token);
  timer = setInterval(() => updateTracking(token), 3000);
}

$('trackBtn').addEventListener('click', () => {
  const token = Number($('trackToken').value);
  if (!Number.isInteger(token) || token <= 0) return showTrackingMessage('Please enter a valid token number.');
  track(token);
});

$('place').addEventListener('click', async () => {
  const payment = document.querySelector('input[name="pay"]:checked').value;
  const note = $('orderNote').value.trim();
  $('place').disabled = true;
  try {
    const res = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
      body: JSON.stringify({ cart, payment, note })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Order rejected');
    Object.keys(cart).forEach(id => delete cart[id]);
    $('orderNote').value = '';
    syncNoteChips();
    showOrder(data);
    track(data.token);
    loadMyOrders();
  } catch (err) {
    showMessage(esc(err.message || 'Order not placed. Try again.'));
  }
  render();
});

async function loadMenu() {
  try {
    const res = await fetch(`${API}/menu`);
    if (!res.ok) throw new Error();
    MENU = await res.json();
    render();
    if (getToken()) loadMyOrders();
  } catch {
    showMessage('Menu did not load. Start the server, then refresh.');
  }
}

function setAuthModal(open) {
  $('auth').classList.toggle('show', open);
  $('authOverlay').classList.toggle('show', open);
}

function syncAuthUI() {
  const student = getStudent();
  const loggedIn = Boolean(student && getToken());
  $('accountStatus').textContent = loggedIn ? `Welcome, ${student.name}` : 'Not logged in';
  $('logoutBtn').hidden = !loggedIn;
  $('openAuth').hidden = loggedIn;
  setAuthModal(!loggedIn);

  const savedToken = localStorage.getItem('canteenxLastToken');
  if (loggedIn && savedToken) track(Number(savedToken));
  loadMyOrders();
  render();
}

$('showLogin').addEventListener('click', () => {
  $('loginForm').hidden = false;
  $('registerForm').hidden = true;
  $('authMessage').textContent = '';
});

$('showRegister').addEventListener('click', () => {
  $('loginForm').hidden = true;
  $('registerForm').hidden = false;
  $('authMessage').textContent = '';
});

$('openAuth').addEventListener('click', () => setAuthModal(true));
$('closeAuth').addEventListener('click', () => setAuthModal(false));
document.addEventListener('keydown', e => e.key === 'Escape' && setAuthModal(false));

$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('authMessage').textContent = 'Logging in...';
  try {
    const res = await fetch(`${API}/students/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: $('loginEmail').value, password: $('loginPassword').value })
    });
    const data = await res.json();
    if (!res.ok) return ($('authMessage').textContent = data.error || 'Login failed');

    sessionStorage.setItem('canteenxToken', data.token);
    sessionStorage.setItem('canteenxStudent', JSON.stringify(data.student));
    $('authMessage').textContent = '';
    $('loginForm').reset();
    syncAuthUI();
  } catch {
    $('authMessage').textContent = 'Server connection failed. Please try again.';
  }
});

$('registerForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('authMessage').textContent = 'Creating account...';
  try {
    const email = $('registerEmail').value;
    const res = await fetch(`${API}/students/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: $('registerName').value,
        email,
        password: $('registerPassword').value
      })
    });
    const data = await res.json();
    if (!res.ok) return ($('authMessage').textContent = data.error || 'Registration failed');

    $('authMessage').textContent = 'Registration successful! Please login.';
    $('registerForm').reset();
    $('registerForm').hidden = true;
    $('loginForm').hidden = false;
    $('loginEmail').value = email;
  } catch {
    $('authMessage').textContent = 'Server connection failed.';
  }
});

$('logoutBtn').addEventListener('click', () => {
  clearInterval(timer);
  sessionStorage.removeItem('canteenxToken');
  sessionStorage.removeItem('canteenxStudent');
  localStorage.removeItem('canteenxLastToken');
  $('token').hidden = true;
  $('trackingResult').hidden = true;
  syncAuthUI();
});

syncAuthUI();
loadMenu();
setInterval(loadMenu, 5000);