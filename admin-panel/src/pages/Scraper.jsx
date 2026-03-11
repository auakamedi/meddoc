import { useEffect, useState } from 'react'
import {
    AlertTriangle,
    BookOpen,
    Database,
    FileText,
    LoaderCircle,
    Play,
    School,
    Square,
    Trash2
} from 'lucide-react'
import api from '../api'

function StatCard({ title, value, icon: Icon, tone = 'text-primary bg-primary/15' }) {
    return (
        <div className="bg-dark-2 rounded-2xl border border-white/5 p-5">
            <div className="flex items-center justify-between mb-3">
                <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${tone}`}>
                    <Icon size={20} />
                </div>
            </div>
            <div className="text-3xl font-bold">{value}</div>
            <div className="text-sm text-gray-400 mt-1">{title}</div>
        </div>
    )
}

function ActionButton({ children, onClick, disabled = false, tone = 'primary', icon: Icon }) {
    const toneClass = tone === 'danger'
        ? 'bg-rose-500/15 text-rose-200 border-rose-500/20 hover:bg-rose-500/25'
        : tone === 'secondary'
            ? 'bg-white/5 text-white border-white/10 hover:bg-white/10'
            : 'bg-primary/15 text-primary border-primary/20 hover:bg-primary/25'

    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition disabled:opacity-50 disabled:cursor-not-allowed ${toneClass}`}
        >
            {Icon ? <Icon size={16} /> : null}
            {children}
        </button>
    )
}

function formatDateTime(value) {
    if (!value) return '-'
    try {
        return new Date(value).toLocaleString('tr-TR')
    } catch {
        return value
    }
}

function renderSummary(summary) {
    if (!summary) return null
    return (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Üniversite</div>
                <div className="font-semibold mt-1">{summary.universities ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Bölüm</div>
                <div className="font-semibold mt-1">{summary.departments ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Ders</div>
                <div className="font-semibold mt-1">{summary.courses ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Sınav</div>
                <div className="font-semibold mt-1">{summary.exams ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Soru</div>
                <div className="font-semibold mt-1">{summary.questions ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Atlanan Sınav</div>
                <div className="font-semibold mt-1">{summary.skipped_exams ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Mod</div>
                <div className="font-semibold mt-1">{summary.mode || '-'}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Üniversite Filtresi</div>
                <div className="font-semibold mt-1">{summary.university_key || 'ALL'}</div>
            </div>

            {clearConfirmOpen ? (
                <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="w-full max-w-md rounded-2xl border border-rose-500/20 bg-dark-2 p-6 space-y-5">
                        <div>
                            <h2 className="text-lg font-semibold">Silme Doğrulaması</h2>
                            <p className="text-sm text-gray-400 mt-1">
                                Veriler silinmeden önce admin giriş bilgileriniz doğrulanmalıdır.
                            </p>
                        </div>

                        <label className="block space-y-2">
                            <span className="text-sm text-gray-300">Admin E-posta</span>
                            <input
                                type="email"
                                value={clearForm.email}
                                onChange={(e) => setClearForm((current) => ({ ...current, email: e.target.value }))}
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3"
                                placeholder="admin@ornek.com"
                            />
                        </label>

                        <label className="block space-y-2">
                            <span className="text-sm text-gray-300">Şifre</span>
                            <input
                                type="password"
                                value={clearForm.password}
                                onChange={(e) => setClearForm((current) => ({ ...current, password: e.target.value }))}
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3"
                                placeholder="Şifrenizi girin"
                            />
                        </label>

                        <div className="flex flex-wrap gap-3 justify-end">
                            <ActionButton
                                onClick={() => {
                                    setClearConfirmOpen(false)
                                    setClearForm({ email: '', password: '' })
                                }}
                                disabled={busy}
                                tone="secondary"
                            >
                                Vazgeç
                            </ActionButton>
                            <ActionButton
                                onClick={handleClearData}
                                disabled={busy || !clearForm.email.trim() || !clearForm.password}
                                tone="danger"
                                icon={Trash2}
                            >
                                Doğrula ve Sil
                            </ActionButton>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    )
}

export default function Scraper() {
    const [stats, setStats] = useState(null)
    const [summary, setSummary] = useState(null)
    const [logs, setLogs] = useState({ stdout: [], stderr: [] })
    const [jobs, setJobs] = useState([])
    const [activeJob, setActiveJob] = useState(null)
    const [config, setConfig] = useState(null)
    const [error, setError] = useState('')
    const [success, setSuccess] = useState('')
    const [busy, setBusy] = useState(false)
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
    const [clearForm, setClearForm] = useState({ email: '', password: '' })
    const [form, setForm] = useState({
        mode: 'incremental',
        university_key: 'ALL',
        rebuild_seeds: false,
        force_exams: false
    })

    useEffect(() => {
        let cancelled = false

        async function load() {
            try {
                const [
                    statsRes,
                    configRes,
                    summaryRes,
                    logsRes,
                    jobsRes
                ] = await Promise.all([
                    api.get('/data/stats'),
                    api.get('/scraper/config'),
                    api.get('/scraper/summary'),
                    api.get('/scraper/logs'),
                    api.get('/scraper/jobs')
                ])
                if (cancelled) return
                setStats(statsRes.data)
                setConfig(configRes.data)
                setSummary(summaryRes.data)
                setLogs(logsRes.data)
                setJobs(jobsRes.data.jobs || [])
                setActiveJob(jobsRes.data.active_job || summaryRes.data.active_job || null)
                setForm((current) => ({
                    ...current,
                    university_key: current.university_key || 'ALL'
                }))
                setError('')
            } catch (err) {
                if (cancelled) return
                setError(err.response?.data?.error || 'Scraper verileri yüklenemedi.')
            }
        }

        load()
        const timer = setInterval(load, 5000)
        return () => {
            cancelled = true
            clearInterval(timer)
        }
    }, [])

    async function refreshAll() {
        const [statsRes, configRes, summaryRes, logsRes, jobsRes] = await Promise.all([
            api.get('/data/stats'),
            api.get('/scraper/config'),
            api.get('/scraper/summary'),
            api.get('/scraper/logs'),
            api.get('/scraper/jobs')
        ])
        setStats(statsRes.data)
        setConfig(configRes.data)
        setSummary(summaryRes.data)
        setLogs(logsRes.data)
        setJobs(jobsRes.data.jobs || [])
        setActiveJob(jobsRes.data.active_job || summaryRes.data.active_job || null)
    }

    async function handleStart() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            await api.post('/scraper/start', form)
            setSuccess('Scraper başlatıldı.')
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper başlatılamadı.')
        } finally {
            setBusy(false)
        }
    }

    async function handleStop() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            await api.post('/scraper/stop')
            setSuccess('Scraper durduruldu.')
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper durdurulamadı.')
        } finally {
            setBusy(false)
        }
    }

    async function handleClearLogs() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            await api.post('/scraper/logs/clear')
            setSuccess('Scraper logları temizlendi.')
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper logları temizlenemedi.')
        } finally {
            setBusy(false)
        }
    }

    async function handleClearData() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            await api.post('/scraper/clear', {
                email: clearForm.email,
                password: clearForm.password
            })
            setSuccess('Scraper verileri temizlendi.')
            setClearConfirmOpen(false)
            setClearForm({ email: '', password: '' })
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper verileri temizlenemedi.')
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="space-y-8">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold">Veri Çekme</h1>
                    <p className="text-gray-400 mt-1">
                        Yeni scraper sistemi bu panelden yönetilir. Varsayılan mod incremental çalışır ve yalnızca yeni veya eksik sınavları çeker.
                    </p>
                </div>
                {activeJob ? (
                    <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/15 text-emerald-200 px-4 py-2 text-sm border border-emerald-500/20">
                        <LoaderCircle size={16} className="animate-spin" />
                        Aktif scraper işi çalışıyor
                    </div>
                ) : (
                    <div className="inline-flex items-center gap-2 rounded-full bg-white/5 text-gray-300 px-4 py-2 text-sm border border-white/10">
                        Beklemede
                    </div>
                )}
            </div>

            {error ? (
                <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 text-rose-200 px-4 py-3 text-sm">
                    {error}
                </div>
            ) : null}

            {success ? (
                <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-200 px-4 py-3 text-sm">
                    {success}
                </div>
            ) : null}

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-5">
                <StatCard title="Üniversite" value={summary?.tracked_universities ?? stats?.universities ?? 0} icon={School} tone="text-cyan-300 bg-cyan-500/15" />
                <StatCard title="Bölüm" value={summary?.tracked_departments ?? stats?.departments ?? 0} icon={Database} tone="text-amber-300 bg-amber-500/15" />
                <StatCard title="Ders" value={summary?.tracked_courses ?? stats?.courses ?? 0} icon={BookOpen} tone="text-violet-300 bg-violet-500/15" />
                <StatCard title="Sınav" value={summary?.tracked_exams ?? stats?.exams ?? 0} icon={FileText} tone="text-emerald-300 bg-emerald-500/15" />
                <StatCard title="Soru" value={summary?.tracked_questions ?? stats?.questions ?? 0} icon={FileText} tone="text-pink-300 bg-pink-500/15" />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[1.1fr,0.9fr] gap-6">
                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-5">
                    <div>
                        <h2 className="text-lg font-semibold">Scraper Kontrolü</h2>
                        <p className="text-sm text-gray-400 mt-1">Tam tarama veya incremental mod arasında seçim yapın. Incremental mod aynı sınavı tekrar çekmez.</p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <label className="space-y-2">
                            <span className="text-sm text-gray-300">Çalışma Modu</span>
                            <select
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3"
                                value={form.mode}
                                onChange={(e) => setForm((current) => ({ ...current, mode: e.target.value }))}
                            >
                                <option value="incremental">Incremental</option>
                                <option value="full">Full</option>
                            </select>
                        </label>

                        <label className="space-y-2">
                            <span className="text-sm text-gray-300">Üniversite</span>
                            <select
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3"
                                value={form.university_key}
                                onChange={(e) => setForm((current) => ({ ...current, university_key: e.target.value }))}
                            >
                                {(config?.universities || [{ key: 'ALL', label: 'Tum Universiteler' }]).map((item) => (
                                    <option key={item.key} value={item.key}>{item.label}</option>
                                ))}
                            </select>
                        </label>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        <label className="rounded-xl bg-black/20 border border-white/10 px-4 py-3 flex items-center gap-3">
                            <input
                                type="checkbox"
                                checked={form.rebuild_seeds}
                                onChange={(e) => setForm((current) => ({ ...current, rebuild_seeds: e.target.checked }))}
                            />
                            <span>Önce PDF seed dosyalarını yeniden üret</span>
                        </label>
                        <label className="rounded-xl bg-black/20 border border-white/10 px-4 py-3 flex items-center gap-3">
                            <input
                                type="checkbox"
                                checked={form.force_exams}
                                onChange={(e) => setForm((current) => ({ ...current, force_exams: e.target.checked }))}
                            />
                            <span>Mevcut sınavları da yeniden tara</span>
                        </label>
                    </div>

                    <div className="flex flex-wrap gap-3">
                        <ActionButton onClick={handleStart} disabled={busy || Boolean(activeJob)} icon={Play}>
                            Scraper Başlat
                        </ActionButton>
                        <ActionButton onClick={handleStop} disabled={busy || !activeJob} tone="danger" icon={Square}>
                            Scraper Durdur
                        </ActionButton>
                        <ActionButton onClick={handleClearLogs} disabled={busy} tone="secondary">
                            Log Temizle
                        </ActionButton>
                        <ActionButton onClick={() => setClearConfirmOpen(true)} disabled={busy || Boolean(activeJob)} tone="danger" icon={Trash2}>
                            Veriyi Temizle
                        </ActionButton>
                    </div>

                    <div className="rounded-2xl bg-black/20 border border-white/5 p-4 space-y-3">
                        <div className="text-sm font-semibold">Son Çalıştırma Özeti</div>
                        {summary?.latest_run ? (
                            <>
                                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                                    <div>
                                        <div className="text-gray-400">Durum</div>
                                        <div className="font-semibold mt-1">{summary.latest_run.status}</div>
                                    </div>
                                    <div>
                                        <div className="text-gray-400">Mod</div>
                                        <div className="font-semibold mt-1">{summary.latest_run.mode}</div>
                                    </div>
                                    <div>
                                        <div className="text-gray-400">Başladı</div>
                                        <div className="font-semibold mt-1">{formatDateTime(summary.latest_run.started_at)}</div>
                                    </div>
                                    <div>
                                        <div className="text-gray-400">Bitti</div>
                                        <div className="font-semibold mt-1">{formatDateTime(summary.latest_run.finished_at)}</div>
                                    </div>
                                </div>
                                {renderSummary(summary.latest_run.summary)}
                                {summary.latest_run.error_message ? (
                                    <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                                        {summary.latest_run.error_message}
                                    </div>
                                ) : null}
                            </>
                        ) : (
                            <div className="text-sm text-gray-400">Henüz scrape çalıştırılmadı.</div>
                        )}
                    </div>
                </div>

                <div className="space-y-6">
                    <div className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
                        <h2 className="text-lg font-semibold">Aktif İş ve Loglar</h2>
                        {activeJob ? (
                            <div className="rounded-xl bg-black/20 border border-white/5 px-4 py-4 text-sm space-y-2">
                                <div><span className="text-gray-400">PID:</span> {activeJob.pid}</div>
                                <div><span className="text-gray-400">Mod:</span> {activeJob.mode}</div>
                                <div><span className="text-gray-400">Üniversite:</span> {activeJob.universityKey}</div>
                                <div><span className="text-gray-400">Başladı:</span> {formatDateTime(activeJob.startedAt)}</div>
                            </div>
                        ) : (
                            <div className="rounded-xl bg-black/20 border border-white/5 px-4 py-4 text-sm text-gray-400">
                                Aktif scraper işi yok.
                            </div>
                        )}

                        <div className="grid grid-cols-1 gap-4">
                            <div>
                                <div className="text-sm font-medium mb-2">Stdout</div>
                                <pre className="rounded-xl bg-black/30 border border-white/5 p-4 text-xs text-gray-200 overflow-auto max-h-72 whitespace-pre-wrap">{(logs.stdout || []).join('\n') || 'Log yok.'}</pre>
                            </div>
                            <div>
                                <div className="text-sm font-medium mb-2">Stderr</div>
                                <pre className="rounded-xl bg-black/30 border border-white/5 p-4 text-xs text-amber-100 overflow-auto max-h-56 whitespace-pre-wrap">{(logs.stderr || []).join('\n') || 'Hata logu yok.'}</pre>
                            </div>
                        </div>
                    </div>

                    <div className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
                        <div className="flex items-start gap-3">
                            <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-300 flex items-center justify-center shrink-0">
                                <AlertTriangle size={18} />
                            </div>
                            <div>
                                <h2 className="text-lg font-semibold">Son İş Geçmişi</h2>
                                <p className="text-sm text-gray-400 mt-1">Incremental mod aynı sınavı tekrar indirmez; yalnızca yeni veya eksik kayıtları tamamlar.</p>
                            </div>
                        </div>

                        <div className="space-y-3">
                            {jobs.length ? jobs.map((job) => (
                                <div key={job.id} className="rounded-xl bg-black/20 border border-white/5 px-4 py-4 text-sm space-y-2">
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="font-semibold">{job.source_name}</div>
                                        <div className="text-xs px-2 py-1 rounded-full bg-white/5 border border-white/10">{job.status}</div>
                                    </div>
                                    <div className="grid grid-cols-2 gap-3 text-gray-300">
                                        <div>Mod: {job.mode}</div>
                                        <div>Başlangıç: {formatDateTime(job.started_at)}</div>
                                        <div>Bitiş: {formatDateTime(job.finished_at)}</div>
                                        <div>Hata: {job.error_message || '-'}</div>
                                    </div>
                                </div>
                            )) : (
                                <div className="rounded-xl bg-black/20 border border-white/5 px-4 py-4 text-sm text-gray-400">
                                    Kayıtlı scraper işi yok.
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    )
}
