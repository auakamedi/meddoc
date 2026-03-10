import { useEffect, useMemo, useState } from 'react'
import { DownloadCloud, LoaderCircle, RefreshCw, Square, Database, School, BookOpen, FileText } from 'lucide-react'
import api from '../api'

const statusTone = {
    success: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/20',
    running: 'bg-primary/15 text-primary border border-primary/20',
    error: 'bg-rose-500/15 text-rose-300 border border-rose-500/20'
}

const statusLabel = {
    success: 'Tamamlandi',
    running: 'Calisiyor',
    error: 'Hata'
}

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

function ProgressRow({ label, current, total }) {
    const safeTotal = total > 0 ? total : 0
    const pct = safeTotal ? Math.max(0, Math.min(100, Math.round((current / safeTotal) * 100))) : 0

    return (
        <div>
            <div className="flex items-center justify-between text-xs text-gray-400 mb-2">
                <span>{label}</span>
                <span>{current} / {total || 0}</span>
            </div>
            <div className="h-2 rounded-full bg-white/5 overflow-hidden">
                <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${pct}%` }} />
            </div>
        </div>
    )
}

export default function Scraper() {
    const [stats, setStats] = useState(null)
    const [summary, setSummary] = useState(null)
    const [jobs, setJobs] = useState([])
    const [universities, setUniversities] = useState([])
    const [selectedUniversity, setSelectedUniversity] = useState('ALL')
    const [forceFull, setForceFull] = useState(false)
    const [loading, setLoading] = useState(true)
    const [actionLoading, setActionLoading] = useState(false)
    const [error, setError] = useState('')

    const activeJob = useMemo(() => jobs.find(job => job.active || job.status === 'running') || null, [jobs])

    useEffect(() => {
        loadAll()
    }, [])

    useEffect(() => {
        if (!activeJob) return undefined
        const timer = setInterval(loadAll, 5000)
        return () => clearInterval(timer)
    }, [activeJob])

    async function loadAll() {
        try {
            const [{ data: statsData }, { data: summaryData }, { data: logsData }, { data: configData }] = await Promise.all([
                api.get('/data/stats'),
                api.get('/scraper/summary'),
                api.get('/scraper/logs'),
                api.get('/scraper/config')
            ])
            setStats(statsData)
            setSummary(summaryData)
            setJobs(logsData || [])
            setUniversities(configData?.universities || [])
            setError('')
        } catch (err) {
            console.error('Scraper panel load error:', err)
            setError(err.response?.data?.error || 'Scraper paneli yuklenemedi.')
        } finally {
            setLoading(false)
        }
    }

    async function startScraper() {
        try {
            setActionLoading(true)
            setError('')
            await api.post('/scraper/start', {
                university_key: selectedUniversity,
                force_full: forceFull
            })
            await loadAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Veri cekme baslatilamadi.')
        } finally {
            setActionLoading(false)
        }
    }

    async function stopScraper() {
        if (!activeJob) return
        try {
            setActionLoading(true)
            setError('')
            await api.post('/scraper/stop', {
                university_key: activeJob.university_key || 'ALL'
            })
            await loadAll()
        } catch (err) {
            setError(err.response?.data?.error || 'Veri cekme durdurulamadi.')
        } finally {
            setActionLoading(false)
        }
    }

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64">
                <LoaderCircle className="animate-spin text-primary" size={28} />
            </div>
        )
    }

    return (
        <div className="space-y-8">
            <div>
                <h1 className="text-2xl font-bold">Veri Cekme</h1>
                <p className="text-gray-400 mt-1">Yeni scraper sistemi admin panelinden incremental olarak yonetilir. Degismeyen bolum, ders ve sinav sayfalari tekrar islenmez.</p>
            </div>

            {error ? (
                <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 text-rose-200 px-4 py-3 text-sm">
                    {error}
                </div>
            ) : null}

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
                <StatCard title="Universite" value={stats?.universities ?? 0} icon={School} tone="text-cyan-300 bg-cyan-500/15" />
                <StatCard title="Bolum" value={stats?.departments ?? 0} icon={Database} tone="text-amber-300 bg-amber-500/15" />
                <StatCard title="Ders" value={stats?.courses ?? 0} icon={BookOpen} tone="text-violet-300 bg-violet-500/15" />
                <StatCard title="Sinav" value={stats?.exams ?? 0} icon={FileText} tone="text-emerald-300 bg-emerald-500/15" />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[1.15fr_0.85fr] gap-6">
                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-5">
                    <div className="flex items-start justify-between gap-4">
                        <div>
                            <h2 className="text-lg font-semibold">Scraper Kontrolu</h2>
                            <p className="text-sm text-gray-400 mt-1">Varsayilan mod incremental calisir. Sadece yeni veya degisen sayfalar tekrar parse edilir.</p>
                        </div>
                        <button onClick={loadAll} className="px-3 py-2 rounded-xl border border-white/10 text-sm text-gray-300 hover:border-white/20 inline-flex items-center gap-2">
                            <RefreshCw size={16} /> Yenile
                        </button>
                    </div>

                    <div className="grid md:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm text-gray-300 mb-2">Universite</label>
                            <select
                                value={selectedUniversity}
                                onChange={(e) => setSelectedUniversity(e.target.value)}
                                className="w-full rounded-xl bg-black/20 border border-white/10 px-4 py-3 outline-none"
                                disabled={!!activeJob || actionLoading}
                            >
                                {(universities || []).map((option) => (
                                    <option key={option.key} value={option.key}>{option.label}</option>
                                ))}
                            </select>
                        </div>

                        <div className="rounded-xl border border-white/10 px-4 py-3 flex items-center justify-between bg-black/20">
                            <div>
                                <div className="text-sm font-medium">Tam tarama</div>
                                <div className="text-xs text-gray-400 mt-1">Acil olmadikca kapali kalsin. Aciksa tum sayfalar yeniden islenir.</div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setForceFull(v => !v)}
                                disabled={!!activeJob || actionLoading}
                                className={`w-12 h-7 rounded-full transition ${forceFull ? 'bg-primary' : 'bg-white/10'}`}
                            >
                                <span className={`block w-5 h-5 rounded-full bg-white transition transform ${forceFull ? 'translate-x-6' : 'translate-x-1'}`} />
                            </button>
                        </div>
                    </div>

                    <div className="flex flex-wrap gap-3">
                        <button
                            onClick={startScraper}
                            disabled={!!activeJob || actionLoading}
                            className="px-4 py-3 rounded-xl bg-primary text-white font-medium inline-flex items-center gap-2 disabled:opacity-50"
                        >
                            {actionLoading && !activeJob ? <LoaderCircle className="animate-spin" size={16} /> : <DownloadCloud size={18} />}
                            Veri Cekmeyi Baslat
                        </button>

                        <button
                            onClick={stopScraper}
                            disabled={!activeJob || actionLoading}
                            className="px-4 py-3 rounded-xl border border-rose-500/30 text-rose-300 inline-flex items-center gap-2 disabled:opacity-50"
                        >
                            <Square size={16} /> Aktif Isi Durdur
                        </button>
                    </div>
                </div>

                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
                    <div>
                        <h2 className="text-lg font-semibold">Kaynak Ozet</h2>
                        <p className="text-sm text-gray-400 mt-1">Incremental kararlarini scraper_sources tablosu verir.</p>
                    </div>
                    <div className="grid grid-cols-2 gap-4 text-sm">
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4">
                            <div className="text-gray-400">Takipli Bolum</div>
                            <div className="text-2xl font-bold mt-1">{summary?.tracked_departments ?? 0}</div>
                        </div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4">
                            <div className="text-gray-400">Takipli Ders</div>
                            <div className="text-2xl font-bold mt-1">{summary?.tracked_courses ?? 0}</div>
                        </div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4">
                            <div className="text-gray-400">Takipli Sinav</div>
                            <div className="text-2xl font-bold mt-1">{summary?.tracked_exams ?? 0}</div>
                        </div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4">
                            <div className="text-gray-400">Son Basarili Kaynak</div>
                            <div className="text-2xl font-bold mt-1">{summary?.successful_sources ?? 0}</div>
                        </div>
                    </div>
                    <div className="text-xs text-gray-500">
                        Son tarama: {summary?.last_scraped_at ? new Date(summary.last_scraped_at).toLocaleString('tr-TR') : 'Henuz yok'}
                    </div>
                </div>
            </div>

            {activeJob ? (
                <div className="bg-dark-2 rounded-2xl border border-primary/20 p-6 space-y-5">
                    <div className="flex items-center justify-between gap-4">
                        <div>
                            <h2 className="text-lg font-semibold">Aktif Is</h2>
                            <p className="text-sm text-gray-400 mt-1">
                                {activeJob.university_key === 'ALL' ? 'Tum universiteler' : activeJob.university_key} · {activeJob.mode === 'full' ? 'Tam tarama' : 'Incremental'}
                            </p>
                        </div>
                        <span className={`px-3 py-1.5 rounded-full text-xs font-medium ${statusTone.running}`}>Calisiyor</span>
                    </div>

                    <div className="grid md:grid-cols-2 gap-4 text-sm">
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4">
                            <div className="text-gray-400 mb-1">Guncel Bolum</div>
                            <div className="font-medium">{activeJob.current_department || '-'}</div>
                        </div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4">
                            <div className="text-gray-400 mb-1">Guncel Ders</div>
                            <div className="font-medium">{activeJob.current_course || activeJob.last_completed_course || '-'}</div>
                        </div>
                    </div>

                    <div className="space-y-4">
                        <ProgressRow label="Bolum ilerlemesi" current={activeJob.departments_done} total={activeJob.departments_total} />
                        <ProgressRow label="Ders ilerlemesi" current={activeJob.courses_done} total={activeJob.courses_total} />
                    </div>

                    <div className="grid sm:grid-cols-4 gap-4 text-sm">
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4"><div className="text-gray-400">Yeni soru</div><div className="text-xl font-bold mt-1">{activeJob.questions_saved}</div></div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4"><div className="text-gray-400">Guncellenen soru</div><div className="text-xl font-bold mt-1">{activeJob.questions_updated}</div></div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4"><div className="text-gray-400">Atlanan ders</div><div className="text-xl font-bold mt-1">{activeJob.skipped_courses}</div></div>
                        <div className="rounded-xl bg-black/20 border border-white/5 p-4"><div className="text-gray-400">Atlanan sinav</div><div className="text-xl font-bold mt-1">{activeJob.skipped_exams}</div></div>
                    </div>

                    <div className="text-sm text-gray-400">Son mesaj: <span className="text-gray-200">{activeJob.last_message || activeJob.stage || '-'}</span></div>
                </div>
            ) : null}

            <div className="bg-dark-2 rounded-2xl border border-white/5 overflow-hidden">
                <div className="px-6 py-5 border-b border-white/5">
                    <h2 className="text-lg font-semibold">Son Isler</h2>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[920px] text-sm">
                        <thead className="text-left text-gray-400 border-b border-white/5">
                            <tr>
                                <th className="px-6 py-4 font-medium">Tarih</th>
                                <th className="px-6 py-4 font-medium">Universite</th>
                                <th className="px-6 py-4 font-medium">Mod</th>
                                <th className="px-6 py-4 font-medium">Durum</th>
                                <th className="px-6 py-4 font-medium">Ilerleme</th>
                                <th className="px-6 py-4 font-medium">Sonuc</th>
                            </tr>
                        </thead>
                        <tbody>
                            {jobs.length === 0 ? (
                                <tr>
                                    <td colSpan="6" className="px-6 py-10 text-center text-gray-500">Henuz scraper kaydi yok.</td>
                                </tr>
                            ) : jobs.map(job => (
                                <tr key={job.id} className="border-b border-white/5 last:border-b-0 align-top">
                                    <td className="px-6 py-4 text-gray-400 whitespace-nowrap">{new Date(job.created_at).toLocaleString('tr-TR')}</td>
                                    <td className="px-6 py-4 font-medium">{job.university_key || 'ALL'}</td>
                                    <td className="px-6 py-4 text-gray-300">{job.mode === 'full' ? 'Tam tarama' : 'Incremental'}</td>
                                    <td className="px-6 py-4"><span className={`px-3 py-1 rounded-full text-xs font-medium ${statusTone[job.status] || 'bg-white/10 text-gray-200 border border-white/10'}`}>{statusLabel[job.status] || job.status}</span></td>
                                    <td className="px-6 py-4 text-gray-300">
                                        <div>{job.current_department || '-'}</div>
                                        <div className="text-xs text-gray-500 mt-1">{job.current_course || job.last_completed_course || '-'}</div>
                                    </td>
                                    <td className="px-6 py-4 text-gray-300">
                                        <div>+{job.questions_saved} yeni, {job.questions_updated} guncel</div>
                                        <div className="text-xs text-gray-500 mt-1">Atlanan: bolum {job.skipped_departments} · ders {job.skipped_courses} · sinav {job.skipped_exams}</div>
                                        {job.error_message ? <div className="text-xs text-rose-300 mt-2">{job.error_message}</div> : null}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    )
}
