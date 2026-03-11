const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { pool } = require('../db-v2');
const { config } = require('../config');

const BACKUP_KEEP_COUNT = 3;

function getBackupsDir() {
    return config.backupsDir;
}

function quoteIdent(value) {
    return `"${String(value).replace(/"/g, '""')}"`;
}

async function ensureDir(dir) {
    await fsp.mkdir(dir, { recursive: true });
}

function makeBackupId() {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

function normalizeCell(value) {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (Buffer.isBuffer(value)) return value.toString('base64');
    if (typeof value === 'object' && value !== null) return JSON.stringify(value);
    return value;
}

async function listTableNames(client) {
    const result = await client.query(`
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY tablename
    `);
    return result.rows.map((row) => row.tablename);
}

async function fetchTableRows(client, tableName) {
    const result = await client.query(`SELECT * FROM ${quoteIdent(tableName)}`);
    return result.rows.map((row) => {
        const next = {};
        for (const [key, value] of Object.entries(row)) {
            next[key] = normalizeCell(value);
        }
        return next;
    });
}

async function buildDatabaseSnapshot(client) {
    const tableNames = await listTableNames(client);
    const tables = {};
    const tableCounts = {};

    for (const tableName of tableNames) {
        const rows = await fetchTableRows(client, tableName);
        tables[tableName] = rows;
        tableCounts[tableName] = rows.length;
    }

    return { tables, tableCounts };
}

function getUploadsDir() {
    return config.uploadsDir;
}

async function copyUploadsToBackup(targetDir) {
    const uploadsDir = getUploadsDir();
    const backupUploadsDir = path.join(targetDir, 'uploads');
    await ensureDir(backupUploadsDir);

    if (!fs.existsSync(uploadsDir)) {
        return { copied: false, fileCount: 0 };
    }

    fs.cpSync(uploadsDir, backupUploadsDir, { recursive: true, force: true });

    let fileCount = 0;
    const stack = [backupUploadsDir];
    while (stack.length) {
        const current = stack.pop();
        const entries = fs.readdirSync(current, { withFileTypes: true });
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) stack.push(full);
            else fileCount += 1;
        }
    }

    return { copied: true, fileCount };
}

async function loadMetadata(backupDir) {
    const metadataPath = path.join(backupDir, 'metadata.json');
    if (!fs.existsSync(metadataPath)) return null;
    try {
        return JSON.parse(await fsp.readFile(metadataPath, 'utf8'));
    } catch {
        return null;
    }
}

async function listBackups() {
    const backupsDir = getBackupsDir();
    await ensureDir(backupsDir);

    const entries = await fsp.readdir(backupsDir, { withFileTypes: true });
    const items = [];

    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const fullPath = path.join(backupsDir, entry.name);
        const metadata = await loadMetadata(fullPath);
        if (!metadata) continue;

        items.push({
            ...metadata,
            path: fullPath
        });
    }

    items.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return items;
}

async function pruneBackups(keepCount = BACKUP_KEEP_COUNT) {
    const backups = await listBackups();
    const remove = backups.slice(keepCount);

    for (const backup of remove) {
        await fsp.rm(backup.path, { recursive: true, force: true });
    }

    return {
        kept: Math.min(backups.length, keepCount),
        removed: remove.length
    };
}

async function createBackup({ trigger = 'manual' } = {}) {
    const client = await pool.connect();
    try {
        const backupsDir = getBackupsDir();
        await ensureDir(backupsDir);

        const id = makeBackupId();
        const backupDir = path.join(backupsDir, id);
        await ensureDir(backupDir);

        const snapshot = await buildDatabaseSnapshot(client);
        const uploadsInfo = await copyUploadsToBackup(backupDir);

        const dbPath = path.join(backupDir, 'database.json');
        await fsp.writeFile(dbPath, JSON.stringify(snapshot.tables), 'utf8');

        const metadata = {
            id,
            trigger,
            created_at: new Date().toISOString(),
            table_counts: snapshot.tableCounts,
            uploads: uploadsInfo,
            keep_count: BACKUP_KEEP_COUNT
        };

        await fsp.writeFile(path.join(backupDir, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf8');
        const pruneResult = await pruneBackups(BACKUP_KEEP_COUNT);

        return {
            ...metadata,
            prune: pruneResult
        };
    } finally {
        client.release();
    }
}

async function getForeignKeyGraph(client, tableNames) {
    const result = await client.query(`
        SELECT
            tc.table_name AS child_table,
            ccu.table_name AS parent_table
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
            AND tc.table_schema = kcu.table_schema
        JOIN information_schema.constraint_column_usage ccu
            ON ccu.constraint_name = tc.constraint_name
            AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_schema = 'public'
    `);

    const set = new Set(tableNames);
    const graph = new Map();
    const indegree = new Map();
    for (const tableName of tableNames) {
        graph.set(tableName, new Set());
        indegree.set(tableName, 0);
    }

    for (const row of result.rows) {
        if (!set.has(row.child_table) || !set.has(row.parent_table)) continue;
        if (graph.get(row.parent_table).has(row.child_table)) continue;
        graph.get(row.parent_table).add(row.child_table);
        indegree.set(row.child_table, indegree.get(row.child_table) + 1);
    }

    const queue = [...tableNames].filter((table) => indegree.get(table) === 0).sort();
    const order = [];

    while (queue.length) {
        const table = queue.shift();
        order.push(table);
        for (const child of graph.get(table)) {
            indegree.set(child, indegree.get(child) - 1);
            if (indegree.get(child) === 0) {
                queue.push(child);
                queue.sort();
            }
        }
    }

    for (const table of tableNames) {
        if (!order.includes(table)) order.push(table);
    }

    return order;
}

async function restoreUploads(backupDir) {
    const backupUploadsDir = path.join(backupDir, 'uploads');
    const uploadsDir = getUploadsDir();

    if (!fs.existsSync(backupUploadsDir)) return;

    await fsp.mkdir(path.dirname(uploadsDir), { recursive: true });
    if (fs.existsSync(uploadsDir)) {
        await fsp.rm(uploadsDir, { recursive: true, force: true });
    }
    fs.cpSync(backupUploadsDir, uploadsDir, { recursive: true, force: true });
}

async function restoreTableRows(client, tableName, rows) {
    if (!rows.length) return;

    const columns = Object.keys(rows[0]);
    const columnSql = columns.map(quoteIdent).join(', ');

    for (const row of rows) {
        const values = columns.map((column) => normalizeCell(row[column]));
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
        await client.query(
            `INSERT INTO ${quoteIdent(tableName)} (${columnSql}) VALUES (${placeholders})`,
            values
        );
    }
}

async function restoreSequences(client, tableNames) {
    for (const tableName of tableNames) {
        const columns = await client.query(`
            SELECT a.attname AS column_name,
                   pg_get_serial_sequence($1, a.attname) AS sequence_name
            FROM pg_class c
            JOIN pg_attribute a ON a.attrelid = c.oid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relname = $2
              AND a.attnum > 0
              AND NOT a.attisdropped
        `, [`public.${tableName}`, tableName]);

        for (const row of columns.rows) {
            if (!row.sequence_name) continue;
            const maxRes = await client.query(
                `SELECT COALESCE(MAX(${quoteIdent(row.column_name)}), 0) AS max_value FROM ${quoteIdent(tableName)}`
            );
            const maxValue = Number(maxRes.rows[0].max_value || 0);
            if (maxValue > 0) {
                await client.query('SELECT setval($1, $2, true)', [row.sequence_name, maxValue]);
            }
        }
    }
}

async function restoreBackup(backupId) {
    const backups = await listBackups();
    const target = backups.find((item) => item.id === backupId);
    if (!target) {
        const err = new Error('BACKUP_NOT_FOUND');
        err.code = 'BACKUP_NOT_FOUND';
        throw err;
    }

    const databasePath = path.join(target.path, 'database.json');
    if (!fs.existsSync(databasePath)) {
        const err = new Error('BACKUP_DATABASE_NOT_FOUND');
        err.code = 'BACKUP_DATABASE_NOT_FOUND';
        throw err;
    }

    const payload = JSON.parse(await fsp.readFile(databasePath, 'utf8'));
    const tableNames = Object.keys(payload);
    const restoreOrder = await getForeignKeyGraph(pool, tableNames);
    const truncateOrder = [...restoreOrder].reverse();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (truncateOrder.length) {
            await client.query(`TRUNCATE TABLE ${truncateOrder.map(quoteIdent).join(', ')} RESTART IDENTITY CASCADE`);
        }

        for (const tableName of restoreOrder) {
            await restoreTableRows(client, tableName, payload[tableName] || []);
        }

        await restoreSequences(client, restoreOrder);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    await restoreUploads(target.path);
    return target;
}

module.exports = {
    BACKUP_KEEP_COUNT,
    createBackup,
    listBackups,
    pruneBackups,
    restoreBackup,
    getBackupsDir
};
