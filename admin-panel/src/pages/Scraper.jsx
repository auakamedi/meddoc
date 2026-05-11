import { useEffect, useState } from 'react'
import {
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
                <div className="text-gray-400">Universite</div>
                <div className="font-semibold mt-1">{summary.universities ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Bolum</div>
                <div className="font-semibold mt-1">{summary.departments ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Ders</div>
                <div className="font-semibold mt-1">{summary.courses ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Sinav</div>
                <div className="font-semibold mt-1">{summary.exams ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Soru</div>
                <div className="font-semibold mt-1">{summary.questions ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Atlanan Sinav</div>
                <div className="font-semibold mt-1">{summary.skipped_exams ?? 0}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Mod</div>
                <div className="font-semibold mt-1">{summary.mode || '-'}</div>
            </div>
            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                <div className="text-gray-400">Universite Filtresi</div>
                <div className="font-semibold mt-1">{summary.university_key || 'ALL'}</div>
            </div>
        </div>
    )
}

export default function Scraper() {
    const [stats, setStats] = useState(null)
    const [summary, setSummary] = useState(null)
    const [logs, setLogs] = useState({ stdout: [], stderr: [] })
    const [activeJob, setActiveJob] = useState(null)
    const [activeRun, setActiveRun] = useState(null)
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

    async function refreshAll() {
        const [statsRes, configRes, summaryRes, logsRes] = await Promise.all([
            api.get('/data/stats'),
            api.get('/scraper/config'),
            api.get('/scraper/summary'),
            api.get('/scraper/logs')
        ])

        setStats(statsRes.data)
        setConfig(configRes.data)
        setSummary(summaryRes.data)
        setLogs(logsRes.data)
        setActiveJob(summaryRes.data.active_job || null)
        setActiveRun(summaryRes.data.active_run || null)
    }

    useEffect(() => {
        let cancelled = false

        async function load() {
            try {
                const [statsRes, configRes, summaryRes, logsRes] = await Promise.all([
                    api.get('/data/stats'),
                    api.get('/scraper/config'),
                    api.get('/scraper/summary'),
                    api.get('/scraper/logs')
                ])

                if (cancelled) return

                setStats(statsRes.data)
                setConfig(configRes.data)
                setSummary(summaryRes.data)
                setLogs(logsRes.data)
                setActiveJob(summaryRes.data.active_job || null)
                setActiveRun(summaryRes.data.active_run || null)
                setForm((current) => ({
                    ...current,
                    mode: current.mode || configRes.data?.safe_defaults?.mode || 'incremental'
                }))
                setError('')
            } catch (err) {
                if (cancelled) return
                setError(err.response?.data?.error || 'Scraper verileri yuklenemedi.')
            }
        }

        load()
        const timer = setInterval(load, 5000)

        return () => {
            cancelled = true
            clearInterval(timer)
        }
    }, [])

    async function handleStart() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            const payload = {
                ...form,
                force_exams: form.mode === 'full' ? form.force_exams : false
            }
            const { data } = await api.post('/scraper/start', payload)
            setActiveJob(data?.job || null)
            setActiveRun((current) => current || null)
            setSuccess('Scraper baslatildi.')
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper baslatilamadi.')
        } finally {
            setBusy(false)
        }
    }

    async function handleStop() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            const { data } = await api.post('/scraper/stop', {})
            setActiveJob(null)
            setActiveRun(null)
            setSuccess(data?.message || 'Scraper durduruldu.')
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper durdurulamadi.')
        } finally {
            setBusy(false)
        }
    }

    async function handleClearLogs() {
        setBusy(true)
        setError('')
        setSuccess('')
        try {
            await api.post('/scraper/logs/clear', {})
            setSuccess('Scraper loglari temizlendi.')
            await refreshAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Scraper loglari temizlenemedi.')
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
            {clearConfirmOpen ? (
                <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="w-full max-w-md rounded-2xl border border-rose-500/20 bg-dark-2 p-6 space-y-5">
                        <div>
                            <h2 className="text-lg font-semibold">Silme Dogrulamasi</h2>
                            <p className="text-sm text-gray-400 mt-1">
                                Veriler silinmeden once admin giris bilgileriniz dogrulanmalidir.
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
                            <span className="text-sm text-gray-300">Sifre</span>
                            <input
                                type="password"
                                value={clearForm.password}
                                onChange={(e) => setClearForm((current) => ({ ...current, password: e.target.value }))}
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3"
                                placeholder="Sifrenizi girin"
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
                                Vazgec
                            </ActionButton>
                            <ActionButton
                                onClick={handleClearData}
                                disabled={busy || !clearForm.email.trim() || !clearForm.password}
                                tone="danger"
                                icon={Trash2}
                            >
                                Dogrula ve Sil
                            </ActionButton>
                        </div>
                    </div>
                </div>
            ) : null}

            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold">Veri Cekme</h1>
                    <p className="text-gray-400 mt-1">
                        Yeni scraper sistemi bu panelden yonetilir. Varsayilan mod incremental calisir ve yalnizca yeni veya eksik sinavlari ceker.
                    </p>
                </div>
                {activeJob || activeRun ? (
                    <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/15 text-emerald-200 px-4 py-2 text-sm border border-emerald-500/20 self-start">
                        <LoaderCircle size={16} className="animate-spin" />
                        Aktif scraper isi calisiyor
                    </div>
                ) : (
                    <div className="inline-flex items-center gap-2 rounded-full bg-white/5 text-gray-300 px-4 py-2 text-sm border border-white/10 self-start">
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
                <StatCard title="Universite" value={summary?.tracked_universities ?? stats?.universities ?? 0} icon={School} tone="text-cyan-300 bg-cyan-500/15" />
                <StatCard title="Bolum" value={summary?.tracked_departments ?? stats?.departments ?? 0} icon={Database} tone="text-amber-300 bg-amber-500/15" />
                <StatCard title="Ders" value={summary?.tracked_courses ?? stats?.courses ?? 0} icon={BookOpen} tone="text-violet-300 bg-violet-500/15" />
                <StatCard title="Sinav" value={summary?.tracked_exams ?? stats?.exams ?? 0} icon={FileText} tone="text-emerald-300 bg-emerald-500/15" />
                <StatCard title="Soru" value={summary?.tracked_questions ?? stats?.questions ?? 0} icon={FileText} tone="text-pink-300 bg-pink-500/15" />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[1.1fr,0.9fr] gap-6">
                <div className="bg-dark-2 rounded-2xl border border-white/5 p-5 sm:p-6 space-y-5">
                    <div>
                        <h2 className="text-lg font-semibold">Scraper Kontrolu</h2>
                        <p className="text-sm text-gray-400 mt-1">
                            Tam tarama veya incremental mod arasinda secim yapin. Incremental mod ayni sinavi tekrar cekmez.
                        </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <label className="space-y-2">
                            <span className="text-sm text-gray-300">Calisma Modu</span>
                            <select
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3"
                                value={form.mode}
                                onChange={(e) => setForm((current) => ({
                                    ...current,
                                    mode: e.target.value,
                                    force_exams: e.target.value === 'full' ? current.force_exams : false
                                }))}
                            >
                                <option value="incremental">Incremental</option>
                                <option value="full">Full</option>
                            </select>
                        </label>

                        <label className="space-y-2">
                            <span className="text-sm text-gray-300">Universite</span>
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
                            <span>Once PDF seed dosyalarini yeniden uret</span>
                        </label>
                        <label className="rounded-xl bg-black/20 border border-white/10 px-4 py-3 flex items-center gap-3">
                            <input
                                type="checkbox"
                                checked={form.force_exams}
                                onChange={(e) => setForm((current) => ({ ...current, force_exams: e.target.checked }))}
                                disabled={form.mode !== 'full'}
                            />
                            <span>Mevcut sinavlari da yeniden tara {form.mode !== 'full' ? '(yalnizca full modda acilir)' : ''}</span>
                        </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <ActionButton onClick={handleStart} disabled={busy || Boolean(activeJob || activeRun)} icon={Play}>
                            Scraper Baslat
                        </ActionButton>
                        <ActionButton onClick={handleStop} disabled={busy || !(activeJob || activeRun)} tone="danger" icon={Square}>
                            Scraper Durdur
                        </ActionButton>
                        <ActionButton onClick={handleClearLogs} disabled={busy} tone="secondary">
                            Log Temizle
                        </ActionButton>
                        <ActionButton onClick={() => setClearConfirmOpen(true)} disabled={busy || Boolean(activeJob || activeRun)} tone="danger" icon={Trash2}>
                            Veriyi Temizle
                        </ActionButton>
                    </div>

                    <div className="rounded-2xl bg-primary/10 border border-primary/20 px-4 py-3 text-sm text-primary">
                        Veri cekme bundan sonra bu panelden yonetilmelidir. Guvenli varsayilan akis incremental moddur; full ve force tarama sadece zorunlu durumlarda kullanilmalidir.
                    </div>

                    <div className="rounded-2xl bg-black/20 border border-white/5 p-4 space-y-3">
                        <div className="text-sm font-semibold">Son Calistirma Ozeti</div>
                        {summary?.latest_run ? (
                            <>
                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                                    <div>
                                        <div className="text-gray-400">Durum</div>
                                        <div className="font-semibold mt-1">{summary.latest_run.status}</div>
                                    </div>
                                    <div>
                                        <div className="text-gray-400">Mod</div>
                                        <div className="font-semibold mt-1">{summary.latest_run.mode}</div>
                                    </div>
                                    <div>
                                        <div className="text-gray-400">Basladi</div>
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
                            <div className="text-sm text-gray-400">Henuz scrape calistirilmadi.</div>
                        )}
                    </div>
                </div>

                <div className="space-y-6">
                    <div className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
                        <h2 className="text-lg font-semibold">Aktif Is ve Loglar</h2>
                        {activeJob || activeRun ? (
                            <div className="rounded-xl bg-black/20 border border-white/5 px-4 py-4 text-sm space-y-2">
                                {activeJob ? <div><span className="text-gray-400">PID:</span> {activeJob.pid}</div> : null}
                                <div><span className="text-gray-400">Mod:</span> {activeJob?.mode || activeRun?.mode || '-'}</div>
                                <div><span className="text-gray-400">Universite:</span> {activeJob?.universityKey || activeRun?.summary?.university_key || 'ALL'}</div>
                                <div><span className="text-gray-400">Basladi:</span> {formatDateTime(activeJob?.startedAt || activeRun?.started_at)}</div>
                                {!activeJob && activeRun ? (
                                    <div className="text-amber-200">
                                        Panel disinda baslamis veya onceki oturumdan kalmis bir kosu bulundu. Durum DB uzerinden izleniyor.
                                    </div>
                                ) : null}
                            </div>
                        ) : (
                            <div className="rounded-xl bg-black/20 border border-white/5 px-4 py-4 text-sm text-gray-400">
                                Aktif scraper isi yok.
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
                </div>
            </div>
        </div>
    )
}
