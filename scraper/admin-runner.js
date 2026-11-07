const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const RUNTIME_DIR = process.env.SCRAPER_RUNTIME_DIR || path.join(__dirname, '.runtime');
const JOB_FILE = path.join(RUNTIME_DIR, 'scraper-job.json');
const LOG_FILE = path.join(RUNTIME_DIR, 'scraper-run.log');
const ERR_FILE = path.join(RUNTIME_DIR, 'scraper-run.err');
const STOP_FILE = path.join(RUNTIME_DIR, 'scraper-stop.json');

function ensureRuntimeDir() {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
}

function readJson(filePath, fallback = null) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
        return fallback;
    }
}

function writeJson(filePath, value) {
    const temporary = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(temporary, filePath);
}

function getJobState() {
    return readJson(JOB_FILE, null);
}

function saveJobState(state) {
    ensureRuntimeDir();
    writeJson(JOB_FILE, state);
}

function clearJobState() {
    try {
        fs.unlinkSync(JOB_FILE);
    } catch { }
}

function getStopRequest() {
    return readJson(STOP_FILE, null);
}

function saveStopRequest(payload) {
    ensureRuntimeDir();
    writeJson(STOP_FILE, payload);
}

function clearStopRequest() {
    try {
        fs.unlinkSync(STOP_FILE);
    } catch { }
}

function isProcessRunning(pid) {
    if (!pid || !Number.isInteger(pid)) return false;
    try {
        process.kill(pid, 0);
        if (process.platform === 'linux') {
            const command = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
            if (!/run-scraper-(?:queue|import)\.js/.test(command)) return false;
        }
        return true;
    } catch {
        return false;
    }
}

function buildScraperEnv(options = {}) {
    const env = { ...process.env };
    env.SCRAPER_MODE = options.mode || 'incremental';
    if (options.universityKey && options.universityKey !== 'ALL') {
        env.SCRAPER_UNIVERSITY_KEY = options.universityKey;
    } else {
        delete env.SCRAPER_UNIVERSITY_KEY;
    }
    env.SCRAPER_REBUILD_SEEDS = options.rebuildSeeds ? 'true' : 'false';
    env.SCRAPER_FORCE_EXAMS = options.forceExams ? 'true' : 'false';
    if (options.resumeRunId) env.SCRAPER_RESUME_RUN_ID = options.resumeRunId;
    else delete env.SCRAPER_RESUME_RUN_ID;
    return env;
}

function startManagedScraper(options = {}) {
    ensureRuntimeDir();

    const existing = getJobState();
    if (existing && isProcessRunning(existing.pid)) {
        const error = new Error('SCRAPER_ALREADY_RUNNING');
        error.code = 'SCRAPER_ALREADY_RUNNING';
        throw error;
    }

    clearStopRequest();
    clearLogs();
    const logFd = fs.openSync(LOG_FILE, 'a');
    const errFd = fs.openSync(ERR_FILE, 'a');
    const child = spawn(process.execPath, ['--max-old-space-size=192', path.join(__dirname, '..', 'scripts', 'run-scraper-queue.js')], {
        cwd: path.join(__dirname, '..'),
        env: buildScraperEnv(options),
        detached: true,
        stdio: ['ignore', logFd, errFd]
    });

    child.unref();
    fs.closeSync(logFd);
    fs.closeSync(errFd);
    child.on('error', (error) => {
        fs.appendFileSync(ERR_FILE, `${error.message}\n`);
        if (getJobState()?.pid === child.pid) clearJobState();
    });

    const state = {
        pid: child.pid,
        mode: options.mode || 'incremental',
        universityKey: options.universityKey || 'ALL',
        rebuildSeeds: Boolean(options.rebuildSeeds),
        forceExams: Boolean(options.forceExams),
        resumeRunId: options.resumeRunId || null,
        startedAt: new Date().toISOString(),
        logFile: LOG_FILE,
        errFile: ERR_FILE
    };

    saveJobState(state);
    return state;
}

function stopProcessTree(pid) {
    if (!pid || !Number.isInteger(pid)) return false;

    if (process.platform === 'win32') {
        const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
        });
        return result.status === 0;
    }

    try {
        process.kill(-pid, 'SIGTERM');
        return true;
    } catch {
        try {
            process.kill(pid, 'SIGTERM');
            return true;
        } catch {
            return false;
        }
    }
}

function stopManagedScraper() {
    const state = getJobState();
    if (!state || !isProcessRunning(state.pid)) {
        clearJobState();
        clearStopRequest();
        return { stopped: false };
    }

    saveStopRequest({
        pid: state.pid,
        requestedAt: new Date().toISOString()
    });

    saveJobState({ ...state, stopping: true });
    return {
        stopped: stopProcessTree(state.pid),
        pid: state.pid
    };
}

function readLogTail(filePath, limit = 200) {
    let fd;
    try {
        fd = fs.openSync(filePath, 'r');
        const size = fs.fstatSync(fd).size;
        const buffer = Buffer.alloc(Math.min(size, 128 * 1024));
        fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, size-buffer.length));
        const lines = buffer.toString('utf8').split(/\r?\n/).filter(Boolean);
        return lines.slice(-limit);
    } catch {
        return [];
    } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function clearLogs() {
    ensureRuntimeDir();
    fs.writeFileSync(LOG_FILE, '', 'utf8');
    fs.writeFileSync(ERR_FILE, '', 'utf8');
}

module.exports = {
    LOG_FILE,
    ERR_FILE,
    JOB_FILE,
    getJobState,
    isProcessRunning,
    startManagedScraper,
    stopManagedScraper,
    readLogTail,
    clearLogs,
    clearJobState,
    STOP_FILE,
    getStopRequest,
    clearStopRequest
};
