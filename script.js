/**
 * script.js — La Maison Restaurant
 * Клиентская логика: 3-шаговое бронирование, схема зала, анимации
 */

/* ══════════════════════════════════════
   Состояние
══════════════════════════════════════ */
const state = {
  selectedTableId    : null,
  selectedTableNum   : null,
  selectedTableSeats : null,
  selectedZone       : null,
};

/* ══════════════════════════════════════
   Утилиты
══════════════════════════════════════ */
function showToast(msg, type = 'info', ms = 4000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className   = `toast ${type} show`;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = 'toast'; }, ms);
}

function formatDate(str) {
  if (!str) return '—';
  const d = new Date(str + 'T00:00:00');
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function scrollToBooking() {
  document.getElementById('booking').scrollIntoView({ behavior: 'smooth' });
}

/* ══════════════════════════════════════
   Header scroll
══════════════════════════════════════ */
window.addEventListener('scroll', () => {
  document.getElementById('site-header')
    .classList.toggle('scrolled', window.scrollY > 60);
}, { passive: true });

/* ══════════════════════════════════════
   Мобильное меню
══════════════════════════════════════ */
document.getElementById('burger').addEventListener('click', function () {
  this.classList.toggle('open');
  document.getElementById('mobile-menu').classList.toggle('open');
});
function closeMobileMenu() {
  document.getElementById('burger').classList.remove('open');
  document.getElementById('mobile-menu').classList.remove('open');
}

/* ══════════════════════════════════════
   Reveal-анимации
══════════════════════════════════════ */
const revealObs = new IntersectionObserver(entries => {
  entries.forEach(e => {
    if (!e.isIntersecting) return;
    const siblings = Array.from(
      e.target.parentElement?.querySelectorAll('.reveal') || []
    );
    const idx = siblings.indexOf(e.target);
    setTimeout(() => e.target.classList.add('visible'), Math.max(idx, 0) * 90);
    revealObs.unobserve(e.target);
  });
}, { threshold: 0.08 });

document.querySelectorAll('.reveal').forEach(el => revealObs.observe(el));

/* ══════════════════════════════════════
   Минимальная дата = сегодня
══════════════════════════════════════ */
(function () {
  const el = document.getElementById('res-date');
  if (!el) return;
  const d  = new Date();
  el.min   = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
})();

/* ══════════════════════════════════════
   Переходы между шагами
══════════════════════════════════════ */
function showStep(id) {
  document.querySelectorAll('.booking-step').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  // Прокручиваем к секции только если шаг виден
  setTimeout(() => {
    document.getElementById('booking').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 50);
}

function goToStep1() { showStep('step-1'); }

function goToStep2() {
  const date   = document.getElementById('res-date').value;
  const time   = document.getElementById('res-time').value;
  const guests = document.getElementById('res-guests').value;
  if (!date)   { showToast('Пожалуйста, выберите дату',  'error'); return; }
  if (!time)   { showToast('Пожалуйста, выберите время', 'error'); return; }
  if (!guests) { showToast('Укажите количество гостей',  'error'); return; }
  showStep('step-2');
  loadFloorPlan();
}

function goToStep3() {
  if (!state.selectedTableId) { showToast('Выберите стол на схеме', 'error'); return; }
  renderBookingSummary();
  showStep('step-3');
}

/* ══════════════════════════════════════
   Загрузка схемы зала
══════════════════════════════════════ */
async function loadFloorPlan() {
  const date     = document.getElementById('res-date').value;
  const time     = document.getElementById('res-time').value;
  const duration = document.getElementById('res-duration').value;
  const guests   = Number(document.getElementById('res-guests').value);

  // Сброс
  state.selectedTableId  = null;
  document.getElementById('btn-to-step3').disabled = true;
  const info = document.getElementById('selected-table-info');
  info.innerHTML = '<p>Нажмите на свободный стол для выбора</p>';
  info.classList.remove('has-table');

  // Удаляем старые столы
  document.querySelectorAll('#floor-plan .table-item').forEach(el => el.remove());

  const loading = document.getElementById('floor-loading');
  loading.style.display = 'flex';

  try {
    const params = new URLSearchParams({ date, time, duration });
    const res    = await fetch('/api/tables?' + params);
    const data   = await res.json();
    if (!data.success) throw new Error(data.message);
    loading.style.display = 'none';
    renderTables(data.tables, guests);
  } catch (err) {
    loading.style.display = 'none';
    showToast('Ошибка загрузки схемы: ' + err.message, 'error');
  }
}

/* ══════════════════════════════════════
   Рендер столов на схеме
══════════════════════════════════════ */
function renderTables(tables, guestsNeeded) {
  const plan = document.getElementById('floor-plan');

  tables.forEach((table, idx) => {
    const tooSmall  = table.seats_count < guestsNeeded;
    const available = table.available && !tooSmall;

    const el = document.createElement('div');
    el.className = 'table-item ' + (available ? 'free' : 'occupied');
    el.style.cssText = `left:${table.pos_x}%; top:${table.pos_y}%; opacity:0; transform:translate(-50%,-50%) scale(.75)`;
    el.dataset.id    = table.table_id;

    const shapeClass = table.shape === 'rect' ? 'rect' : 'circle';
    const tooltip    = available
      ? `Стол №${table.table_number} · ${table.seats_count} мест · ${table.zone_name}`
      : (!table.available
          ? `Стол №${table.table_number} — занят`
          : `Стол №${table.table_number} — мест недостаточно (${table.seats_count})`);

    el.title = tooltip;
    el.innerHTML = `
      <div class="table-shape ${shapeClass}">
        <span class="table-num">#${table.table_number}</span>
        <span class="table-seats">${table.seats_count}м</span>
      </div>
      <span class="table-zone-badge">${table.zone_name}</span>
    `;

    if (available) {
      el.addEventListener('click', () => selectTable(el, table));
    }

    plan.appendChild(el);

    // Анимация появления
    setTimeout(() => {
      el.style.transition = 'opacity .35s ease, transform .35s ease';
      el.style.opacity    = '1';
      el.style.transform  = 'translate(-50%,-50%) scale(1)';
    }, idx * 55 + 80);
  });
}

function selectTable(el, table) {
  // Сбросить предыдущий выбор
  document.querySelectorAll('.table-item.selected').forEach(t => {
    t.classList.remove('selected');
    t.classList.add('free');
  });

  el.classList.replace('free', 'selected');
  state.selectedTableId    = table.table_id;
  state.selectedTableNum   = table.table_number;
  state.selectedTableSeats = table.seats_count;
  state.selectedZone       = table.zone_name;

  const info = document.getElementById('selected-table-info');
  info.innerHTML = `✦ Выбран стол №${table.table_number} — ${table.seats_count} мест · ${table.zone_name}`;
  info.classList.add('has-table');

  document.getElementById('btn-to-step3').disabled = false;
  showToast(`Стол №${table.table_number} выбран`, 'success', 2000);
}

/* ══════════════════════════════════════
   Итоговый блок
══════════════════════════════════════ */
function renderBookingSummary() {
  const date     = document.getElementById('res-date').value;
  const time     = document.getElementById('res-time').value;
  const guests   = document.getElementById('res-guests').value;
  const durSel   = document.getElementById('res-duration');
  const duration = durSel.options[durSel.selectedIndex].text;

  document.getElementById('booking-summary').innerHTML = `
    <div class="summary-item">
      <span class="summary-label">Стол</span>
      <span class="summary-value"><strong>№${state.selectedTableNum}</strong> (${state.selectedTableSeats} мест)</span>
    </div>
    <div class="summary-item">
      <span class="summary-label">Зона</span>
      <span class="summary-value">${state.selectedZone || '—'}</span>
    </div>
    <div class="summary-item">
      <span class="summary-label">Дата</span>
      <span class="summary-value">${formatDate(date)}</span>
    </div>
    <div class="summary-item">
      <span class="summary-label">Время</span>
      <span class="summary-value"><strong>${time}</strong></span>
    </div>
    <div class="summary-item">
      <span class="summary-label">Гостей</span>
      <span class="summary-value">${guests}</span>
    </div>
    <div class="summary-item">
      <span class="summary-label">Длительность</span>
      <span class="summary-value">${duration}</span>
    </div>
  `;
}

/* ══════════════════════════════════════
   Отправка брони
══════════════════════════════════════ */
async function submitReservation() {
  const name    = document.getElementById('c-name').value.trim();
  const phone   = document.getElementById('c-phone').value.trim();
  const email   = document.getElementById('c-email').value.trim();
  const request = document.getElementById('c-request').value.trim();

  if (!name)  { showToast('Введите имя и фамилию', 'error'); return; }
  if (!phone) { showToast('Введите телефон',        'error'); return; }
  if (!email) { showToast('Введите email',           'error'); return; }
  if (!/\S+@\S+\.\S+/.test(email)) { showToast('Некорректный email', 'error'); return; }
  if (!state.selectedTableId)       { showToast('Стол не выбран',    'error'); return; }

  const btn    = document.getElementById('btn-submit');
  const text   = document.getElementById('submit-text');
  const loader = document.getElementById('btn-loader');
  btn.disabled = true;
  text.classList.add('hidden');
  loader.classList.remove('hidden');

  try {
    const payload = {
      full_name        : name,
      phone, email,
      table_id         : state.selectedTableId,
      reservation_date : document.getElementById('res-date').value,
      reservation_time : document.getElementById('res-time').value,
      guests_count     : document.getElementById('res-guests').value,
      duration         : document.getElementById('res-duration').value,
      special_request  : request || null,
    };

    const res  = await fetch('/api/reservations', {
      method : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify(payload),
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.message);

    const firstName = name.split(' ')[0];
    document.getElementById('success-message').textContent =
      `Стол №${state.selectedTableNum} (${state.selectedZone}) на ${payload.reservation_date} в ${payload.reservation_time}. ` +
      `Ждём вас, ${firstName}!`;
    showStep('step-success');

  } catch (err) {
    showToast(err.message || 'Ошибка при бронировании', 'error', 5500);
  } finally {
    btn.disabled = false;
    text.classList.remove('hidden');
    loader.classList.add('hidden');
  }
}

/* ══════════════════════════════════════
   Сброс формы
══════════════════════════════════════ */
function resetBooking() {
  state.selectedTableId    = null;
  state.selectedTableNum   = null;
  state.selectedTableSeats = null;
  state.selectedZone       = null;

  ['res-date','res-time','res-guests','c-name','c-phone','c-email','c-request']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });

  showStep('step-1');
}
