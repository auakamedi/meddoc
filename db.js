const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');
const { config } = require('./config');

const DB_PATH = path.join(__dirname, 'platform.db');

let db;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

function migrate() {
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      school_key TEXT NOT NULL DEFAULT '',
      department_idx INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'user',
      google_id TEXT,
      apple_id TEXT,
      auth_provider TEXT NOT NULL DEFAULT 'email',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      plan TEXT NOT NULL DEFAULT 'monthly',
      starts_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS daily_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      date TEXT NOT NULL,
      seconds_used INTEGER NOT NULL DEFAULT 0,
      UNIQUE(user_id, date)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );



    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      payment_id TEXT UNIQUE NOT NULL,
      conversation_id TEXT NOT NULL,
      price TEXT NOT NULL,
      paid_price TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'TRY',
      status TEXT NOT NULL,
      card_brand TEXT,
      last_four_digits TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id);
  `);

  // Seed default settings
  const defaults = {
    trial_seconds: '600',
    monthly_price: '49.99',
    currency: 'TL',
    trial_days: '0',
    site_name: 'Açık ve Uzaktan Akademi',

  };

  const upsert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    upsert.run(k, v);
  }

  if (config.seedDefaultAdmin) {
    const adminExists = db.prepare('SELECT id FROM users WHERE email = ?').get(config.seedAdminEmail);
    if (!adminExists) {
      const hash = bcrypt.hashSync(config.seedAdminPassword, 10);
      db.prepare(
        "INSERT INTO users (email, password_hash, name, school_key, department_idx, role) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(config.seedAdminEmail, hash, 'Admin', '', 0, 'admin');
      console.log(`Seeded admin user: ${config.seedAdminEmail}`);
    }
  }

  console.log('Database migrated successfully');
}

module.exports = { getDb, migrate };



