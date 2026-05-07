/**
 * server.js — La Maison Restaurant
 * Node.js / Express бэкенд, 3НФ (7 таблиц)
 *
 * ИСПРАВЛЕНИЯ:
 *  1. session middleware стоит ДО express.static и маршрутов
 *  2. seedAdmin исправляет неправильный хэш если он уже в БД
 *  3. Улучшено логирование ошибок входа
 */

require('dotenv').config();
const express = require('express');
const mysql   = require('mysql2/promise');
const bcrypt  = require('bcryptjs');
const session = require('express-session');
const cors    = require('cors');
const path    = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────
// Конфигурация БД
// ─────────────────────────────────────────────
const dbConfig = {
  host    : process.env.DB_HOST     || 'localhost',
  user    : process.env.DB_USER     || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME     || 'restaurant_db',
  charset : 'utf8mb4',
  timezone: '+00:00',
};

let db;

async function initDB() {
  db = await mysql.createPool({
    ...dbConfig,
    waitForConnections: true,
    connectionLimit   : 10,
  });
  // Тестируем соединение
  const conn = await db.getConnection();
  conn.release();
  console.log('✅  Подключение к MySQL установлено');
}

// ─────────────────────────────────────────────
// MIDDLEWARE — порядок критически важен
// ─────────────────────────────────────────────

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ① SESSION — обязательно ПЕРЕД маршрутами
app.use(session({
  secret           : process.env.SESSION_SECRET || 'la_maison_secret_2024',
  resave           : true,           // сохранять сессию при каждом запросе
  saveUninitialized: false,
  cookie: {
    secure  : false,                 // false для http (localhost без https)
    httpOnly: true,
    sameSite: 'lax',
    maxAge  : 24 * 60 * 60 * 1000,  // 24 часа
  },
}));

// ② Статика — после session
app.use(express.static(path.join(__dirname, 'public')));

// ─────────────────────────────────────────────
// Проверка авторизации администратора
// ─────────────────────────────────────────────
function requireAdmin(req, res, next) {
  if (req.session && req.session.adminId) return next();
  return res.status(401).json({ success: false, message: 'Требуется авторизация' });
}

// ─────────────────────────────────────────────
// seedAdmin — создаёт или чинит администратора
//
// Алгоритм:
//  1. Ищем запись admin в таблице admins
//  2. Если не найдена — создаём с правильным хэшем
//  3. Если найдена — проверяем, верен ли хэш для 'admin123'
//     Если хэш неверный (старая запись с чужим хэшем) — обновляем
// ─────────────────────────────────────────────
async function seedAdmin() {
  const [rows] = await db.query("SELECT * FROM admins WHERE login = 'admin'");

  if (!rows.length) {
    // Администратора нет — создаём
    const hash = await bcrypt.hash('admin123', 10);
    await db.query(
      'INSERT INTO admins (login, password) VALUES (?, ?)',
      ['admin', hash]
    );
    console.log('👤  Администратор создан: login=admin  password=admin123');
    return;
  }

  // Администратор есть — проверяем правильность хэша
  const isValid = await bcrypt.compare('admin123', rows[0].password);
  if (!isValid) {
    // Хэш неверный (например, старая версия schema.sql) — исправляем
    const hash = await bcrypt.hash('admin123', 10);
    await db.query(
      "UPDATE admins SET password = ? WHERE login = 'admin'",
      [hash]
    );
    console.log('👤  Хэш администратора исправлен. login=admin  password=admin123');
  } else {
    console.log('👤  Администратор OK: login=admin');
  }
}

// ═══════════════════════════════════════════════════════════
//  ПУБЛИЧНЫЕ МАРШРУТЫ
// ═══════════════════════════════════════════════════════════

/**
 * GET /api/tables?date=&time=&duration=
 */
app.get('/api/tables', async (req, res) => {
  try {
    const { date, time, duration = 120 } = req.query;

    const [tables] = await db.query(`
      SELECT t.*, z.zone_name
      FROM \`tables\` t
      JOIN table_zones z ON t.zone_id = z.zone_id
      ORDER BY t.table_number
    `);

    if (!date || !time) {
      return res.json({
        success: true,
        tables : tables.map(t => ({ ...t, available: true })),
      });
    }

    const [busy] = await db.query(`
      SELECT DISTINCT r.table_id
      FROM reservations r
      JOIN reservation_statuses rs ON r.status_id = rs.status_id
      WHERE r.reservation_date = ?
        AND rs.status_code NOT IN ('cancelled')
        AND ADDTIME(r.reservation_time, SEC_TO_TIME(r.duration * 60)) > ?
        AND r.reservation_time < ADDTIME(?, SEC_TO_TIME(? * 60))
    `, [date, time, time, Number(duration)]);

    const busySet = new Set(busy.map(b => b.table_id));

    res.json({
      success: true,
      tables : tables.map(t => ({ ...t, available: !busySet.has(t.table_id) })),
    });
  } catch (err) {
    console.error('GET /api/tables error:', err);
    res.status(500).json({ success: false, message: 'Ошибка сервера' });
  }
});

/**
 * POST /api/reservations
 */
app.post('/api/reservations', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const {
      full_name, phone, email,
      table_id, reservation_date, reservation_time,
      guests_count, duration = 120,
      special_request,
    } = req.body;

    if (!full_name || !phone || !email || !table_id ||
        !reservation_date || !reservation_time || !guests_count) {
      return res.status(400).json({ success: false, message: 'Заполните все обязательные поля' });
    }

    await conn.beginTransaction();

    const [tables] = await conn.query(`
      SELECT t.*, z.zone_name
      FROM \`tables\` t
      JOIN table_zones z ON t.zone_id = z.zone_id
      WHERE t.table_id = ?
    `, [table_id]);

    if (!tables.length) {
      await conn.rollback();
      return res.status(400).json({ success: false, message: 'Стол не найден' });
    }
    const table = tables[0];

    if (Number(guests_count) > table.seats_count) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: `Стол №${table.table_number} рассчитан только на ${table.seats_count} мест`,
      });
    }

    const [conflicts] = await conn.query(`
      SELECT r.reservation_id
      FROM reservations r
      JOIN reservation_statuses rs ON r.status_id = rs.status_id
      WHERE r.table_id = ?
        AND r.reservation_date = ?
        AND rs.status_code NOT IN ('cancelled')
        AND ADDTIME(r.reservation_time, SEC_TO_TIME(r.duration * 60)) > ?
        AND r.reservation_time < ADDTIME(?, SEC_TO_TIME(? * 60))
    `, [table_id, reservation_date, reservation_time, reservation_time, Number(duration)]);

    if (conflicts.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'Стол уже занят в выбранное время. Выберите другое время или стол.',
      });
    }

    let customerId;
    const [existing] = await conn.query(
      'SELECT customer_id FROM customers WHERE email = ?', [email]
    );
    if (existing.length) {
      customerId = existing[0].customer_id;
      await conn.query(
        'UPDATE customers SET full_name = ?, phone = ? WHERE customer_id = ?',
        [full_name, phone, customerId]
      );
    } else {
      const [r] = await conn.query(
        'INSERT INTO customers (full_name, phone, email) VALUES (?,?,?)',
        [full_name, phone, email]
      );
      customerId = r.insertId;
    }

    const [[statusRow]] = await conn.query(
      "SELECT status_id FROM reservation_statuses WHERE status_code = 'confirmed'"
    );

    const [resResult] = await conn.query(`
      INSERT INTO reservations
        (customer_id, table_id, status_id, reservation_date, reservation_time, guests_count, duration)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [customerId, table_id, statusRow.status_id, reservation_date, reservation_time, guests_count, duration]);

    const reservationId = resResult.insertId;

    if (special_request && special_request.trim()) {
      await conn.query(
        'INSERT INTO special_requests (reservation_id, request_text) VALUES (?, ?)',
        [reservationId, special_request.trim()]
      );
    }

    await conn.commit();
    res.json({ success: true, message: 'Стол успешно забронирован!', reservation_id: reservationId });

  } catch (err) {
    await conn.rollback();
    console.error('POST /api/reservations error:', err);
    res.status(500).json({ success: false, message: 'Ошибка при создании брони' });
  } finally {
    conn.release();
  }
});

// ═══════════════════════════════════════════════════════════
//  АДМИНИСТРАТОР
// ═══════════════════════════════════════════════════════════

/**
 * POST /api/admin/login
 */
app.post('/api/admin/login', async (req, res) => {
  try {
    const { login, password } = req.body;

    if (!login || !password) {
      return res.status(400).json({ success: false, message: 'Введите логин и пароль' });
    }

    const [rows] = await db.query('SELECT * FROM admins WHERE login = ?', [login]);

    if (!rows.length) {
      console.log(`[login] Пользователь "${login}" не найден`);
      return res.status(401).json({ success: false, message: 'Неверный логин или пароль' });
    }

    const admin = rows[0];
    const match = await bcrypt.compare(password, admin.password);

    if (!match) {
      console.log(`[login] Неверный пароль для "${login}"`);
      return res.status(401).json({ success: false, message: 'Неверный логин или пароль' });
    }

    // Записываем сессию и принудительно сохраняем
    req.session.adminId = admin.admin_id;
    req.session.login   = admin.login;

    req.session.save(err => {
      if (err) {
        console.error('[login] Ошибка сохранения сессии:', err);
        return res.status(500).json({ success: false, message: 'Ошибка сохранения сессии' });
      }
      console.log(`[login] Успешный вход: ${admin.login}`);
      res.json({ success: true, login: admin.login });
    });

  } catch (err) {
    console.error('POST /api/admin/login error:', err);
    res.status(500).json({ success: false, message: 'Ошибка сервера: ' + err.message });
  }
});

/**
 * POST /api/admin/logout
 */
app.post('/api/admin/logout', (req, res) => {
  req.session.destroy(() => res.json({ success: true }));
});

/**
 * GET /api/admin/check — проверка активной сессии
 */
app.get('/api/admin/check', (req, res) => {
  if (req.session && req.session.adminId) {
    return res.json({ success: true, login: req.session.login });
  }
  res.status(401).json({ success: false });
});

/**
 * GET /api/admin/reservations?date=&status=
 */
app.get('/api/admin/reservations', requireAdmin, async (req, res) => {
  try {
    const { date, status } = req.query;
    const params = [];
    let where = 'WHERE 1=1';

    if (date)   { where += ' AND r.reservation_date = ?'; params.push(date); }
    if (status) { where += ' AND rs.status_code = ?';     params.push(status); }

    const [rows] = await db.query(`
      SELECT
        r.reservation_id, r.reservation_date, r.reservation_time,
        r.guests_count, r.duration, r.created_at,
        c.full_name, c.phone, c.email,
        t.table_number, t.seats_count,
        z.zone_name,
        rs.status_code, rs.status_name, rs.badge_color,
        GROUP_CONCAT(sr.request_text SEPARATOR ' | ') AS special_requests
      FROM reservations r
      JOIN customers            c  ON r.customer_id = c.customer_id
      JOIN \`tables\`           t  ON r.table_id    = t.table_id
      JOIN table_zones          z  ON t.zone_id     = z.zone_id
      JOIN reservation_statuses rs ON r.status_id   = rs.status_id
      LEFT JOIN special_requests sr ON r.reservation_id = sr.reservation_id
      ${where}
      GROUP BY r.reservation_id
      ORDER BY r.reservation_date DESC, r.reservation_time DESC
    `, params);

    res.json({ success: true, reservations: rows });
  } catch (err) {
    console.error('GET /api/admin/reservations error:', err);
    res.status(500).json({ success: false, message: 'Ошибка сервера' });
  }
});

/**
 * PATCH /api/admin/reservations/:id/status
 */
app.patch('/api/admin/reservations/:id/status', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const allowed = ['pending', 'confirmed', 'cancelled', 'completed'];

    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: 'Недопустимый статус' });
    }

    const [[statusRow]] = await db.query(
      'SELECT status_id FROM reservation_statuses WHERE status_code = ?', [status]
    );

    await db.query(
      'UPDATE reservations SET status_id = ? WHERE reservation_id = ?',
      [statusRow.status_id, id]
    );

    res.json({ success: true, message: 'Статус обновлён' });
  } catch (err) {
    console.error('PATCH /api/admin/reservations/:id/status error:', err);
    res.status(500).json({ success: false, message: 'Ошибка сервера' });
  }
});

/**
 * DELETE /api/admin/reservations/:id
 */
app.delete('/api/admin/reservations/:id', requireAdmin, async (req, res) => {
  try {
    await db.query('DELETE FROM reservations WHERE reservation_id = ?', [req.params.id]);
    res.json({ success: true, message: 'Бронь удалена' });
  } catch (err) {
    console.error('DELETE /api/admin/reservations/:id error:', err);
    res.status(500).json({ success: false, message: 'Ошибка сервера' });
  }
});

/**
 * GET /api/admin/stats
 */
app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  try {
    const [[total]] = await db.query(`
      SELECT COUNT(*) AS cnt FROM reservations r
      JOIN reservation_statuses rs ON r.status_id = rs.status_id
      WHERE rs.status_code != 'cancelled'`);

    const [[today]] = await db.query(`
      SELECT COUNT(*) AS cnt FROM reservations r
      JOIN reservation_statuses rs ON r.status_id = rs.status_id
      WHERE r.reservation_date = CURDATE() AND rs.status_code != 'cancelled'`);

    const [[pending]] = await db.query(`
      SELECT COUNT(*) AS cnt FROM reservations r
      JOIN reservation_statuses rs ON r.status_id = rs.status_id
      WHERE rs.status_code = 'pending'`);

    const [[customers]] = await db.query('SELECT COUNT(*) AS cnt FROM customers');
    const [[zones]]     = await db.query('SELECT COUNT(*) AS cnt FROM table_zones');

    res.json({
      success: true,
      stats  : {
        total    : total.cnt,
        today    : today.cnt,
        pending  : pending.cnt,
        customers: customers.cnt,
        zones    : zones.cnt,
      },
    });
  } catch (err) {
    console.error('GET /api/admin/stats error:', err);
    res.status(500).json({ success: false, message: 'Ошибка сервера' });
  }
});

// ─────────────────────────────────────────────
// SPA fallback маршруты
// ─────────────────────────────────────────────
app.get('/admin', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'admin.html'))
);
app.get('*', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'index.html'))
);

// ─────────────────────────────────────────────
// Запуск
// ─────────────────────────────────────────────
initDB()
  .then(async () => {
    await seedAdmin(); // Создать или исправить администратора
    app.listen(PORT, () => {
      console.log(`🍽️  Сервер:      http://localhost:${PORT}`);
      console.log(`🔑  Админ-панель: http://localhost:${PORT}/admin`);
    });
  })
  .catch(err => {
    console.error('❌  Не удалось подключиться к БД:', err.message);
    process.exit(1);
  });
