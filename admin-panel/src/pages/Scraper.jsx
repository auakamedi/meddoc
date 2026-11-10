import { useEffect, useState } from 'react'
import { Activity, BookOpen, CheckCircle2, Database, ExternalLink, FileText, LoaderCircle, Pause, Play, RefreshCw, School, AlertTriangle } from 'lucide-react'
import api from '../api'

const number = value => Number(value || 0).toLocaleString('tr-TR')
const date = value => value ? new Date(value).toLocaleString('tr-TR') : '—'
const kinds = { catalog: 'Katalog', university: 'Üniversite', sitemap: 'Site haritası', department: 'Bölüm', course: 'Ders', exam: 'Sınav', question: 'Soru' }
const statuses = { pending: 'Bekliyor', running: 'Çalışıyor', done: 'Tamamlandı', failed: 'Hata', unavailable: 'Kaynak eksik / erişilemiyor', success: 'Tamamlandı', error: 'Eksikleri var', cancelled: 'Duraklatıldı' }

function Button({ children, onClick, disabled, icon: Icon, secondary = false }) {
    return <button type="button" onClick={onClick} disabled={disabled}
        className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold transition disabled:opacity-40 disabled:cursor-not-allowed ${secondary ? 'border-white/10 bg-white/5 hover:bg-white/10 text-gray-200' : 'border-primary/30 bg-primary/20 hover:bg-primary/30 text-white'}`}>
        {Icon && <Icon size={17} />}{children}
    </button>
}

export default function Scraper() {
    const [summary, setSummary] = useState(null)
    const [config, setConfig] = useState(null)
    const [stats, setStats] = useState(null)
    const [quality, setQuality] = useState(null)
    const [jobs, setJobs] = useState(null)
    const [qualityOpen, setQualityOpen] = useState(false)
    const [jobsOpen, setJobsOpen] = useState(false)
    const [qualityError, setQualityError] = useState('')
    const [jobsError, setJobsError] = useState('')
    const [statusError, setStatusError] = useState('')
    const [university, setUniversity] = useState('ALL')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [message, setMessage] = useState('')
    const [refreshKey, setRefreshKey] = useState(0)
    const [updatedAt, setUpdatedAt] = useState(null)
    const active = Boolean(summary?.active_job || summary?.active_run)
    const stopping = summary?.active_job?.stopping
    const latest = summary?.latest_run
    const progress = latest?.summary || {}
    const queue = progress.queue || {}
    const finished = (queue.done || 0) + (queue.failed || 0) + (queue.unavailable || 0)
    const percent = queue.total ? Math.min(100, Math.round(finished / queue.total * 100)) : 0

    useEffect(() => {
        let cancelled = false
        let loading = false
        async function load() {
            if (loading) return
            loading = true
            try {
                const { data } = await api.get('/scraper/summary', { params: { view: 'status' } })
                if (cancelled) return
                setSummary(data)
                setUpdatedAt(new Date())
                setStatusError('')
            } catch (err) {
                if (!cancelled) setStatusError(err.response?.data?.error || 'Tarama durumu alınamadı. Yenile düğmesiyle tekrar deneyin.')
            } finally { loading = false }
        }
        load()
        const timer = setInterval(() => { if (!document.hidden) load() }, 5000)
        return () => { cancelled = true; clearInterval(timer) }
    }, [refreshKey])

    useEffect(() => {
        const controller = new AbortController()
        api.get('/scraper/config', { signal: controller.signal }).then(({ data }) => setConfig(data)).catch(() => {
            if (!controller.signal.aborted) setError('Tarama ayarları yüklenemedi. Yenile düğmesiyle tekrar deneyin.')
        })
        let loading = false
        async function loadStats() {
            if (loading) return
            loading = true
            try {
                const { data } = await api.get('/data/stats', { signal: controller.signal })
                setStats(data)
            } catch {
                if (!controller.signal.aborted) setStats(null)
            } finally {
                loading = false
            }
        }
        loadStats()
        const timer = setInterval(() => { if (!document.hidden) loadStats() }, 60000)
        return () => { controller.abort(); clearInterval(timer) }
    }, [refreshKey])

    useEffect(() => {
        if (!qualityOpen) return
        const controller = new AbortController()
        setQualityError('')
        api.get('/scraper/quality', { signal: controller.signal, params: { view: 'overview' } }).then(({ data }) => setQuality(data)).catch(() => {
            if (!controller.signal.aborted) setQualityError('Veri sağlığı raporu alınamadı. Yenile düğmesiyle tekrar deneyin.')
        })
        return () => controller.abort()
    }, [qualityOpen, refreshKey])

    useEffect(() => {
        if (!jobsOpen) return
        const controller = new AbortController()
        setJobsError('')
        api.get('/scraper/jobs', { signal: controller.signal }).then(({ data }) => setJobs(data.jobs || [])).catch(() => {
            if (!controller.signal.aborted) setJobsError('Tarama geçmişi alınamadı. Yenile düğmesiyle tekrar deneyin.')
        })
        return () => controller.abort()
    }, [jobsOpen, refreshKey, latest?.id, latest?.status])

    async function action(path, payload, success) {
        setBusy(true); setError(''); setMessage('')
        try {
            await api.post(path, payload)
            setMessage(success)
            setSummary(null)
            setRefreshKey(value => value + 1)
        } catch (err) { setError(err.response?.data?.error || 'İşlem tamamlanamadı.') }
        finally { setBusy(false) }
    }

    const cards = [
        ['Üniversite', stats?.universities, School], ['Bölüm', stats?.departments, Database],
        ['Ders', stats?.courses, BookOpen], ['Sınav', stats?.exams, FileText], ['Soru', stats?.questions, CheckCircle2]
    ]
    const controlsReady = Boolean(config && summary && !statusError)
    return <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
                <h1 className="text-2xl font-bold">Scraper Kontrolü</h1>
                <p className="text-gray-400 mt-2 max-w-3xl">Kaynak kataloğunu kontrol edin ve yeni veya değişen içerikleri aktarın.</p>
                <div className="flex flex-wrap gap-3 mt-2">{['auzef','anadolu-aof','ataturk-aof','ankuzef'].map(root => <a key={root} href={'https://lolonolo.com/' + root + '/'} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary text-sm">{root.toUpperCase()} <ExternalLink size={13} /></a>)}</div>
            </div>
            <Button secondary icon={RefreshCw} onClick={() => { setError(''); setRefreshKey(value => value + 1) }}>Yenile</Button>
        </div>

        {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-200 p-4">{error}</div>}
        {statusError && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-200 p-4">{statusError}</div>}
        {message && <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-200 p-4">{message}</div>}

        <div className="grid grid-cols-2 xl:grid-cols-5 gap-4">
            {cards.map(([label, value, Icon]) => <div key={label} className="bg-dark-2 rounded-2xl border border-white/5 p-5">
                <Icon size={20} className="text-primary mb-3" /><div className="text-3xl font-bold">{value == null ? '—' : number(value)}</div><div className="text-gray-400 text-sm mt-1">{label}</div>
            </div>)}
        </div>

        <div className="grid xl:grid-cols-3 gap-5">
            <section className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
                <h2 className="font-semibold text-lg">Tarama yönetimi</h2>
                <label className="block text-sm text-gray-300" htmlFor="scraper-university">Üniversite</label>
                <select id="scraper-university" value={university} disabled={active || busy} onChange={e => setUniversity(e.target.value)} className="w-full rounded-xl border border-white/10 bg-dark-3 px-3 py-3">
                    {(config?.universities || [{ key: 'ALL', label: 'Tüm üniversiteler' }]).map(u => <option key={u.key} value={u.key}>{u.label}</option>)}
                </select>
                <div className="flex flex-col gap-3">
                    <Button icon={Play} disabled={busy || active || !controlsReady} onClick={() => action('/scraper/start', { mode: 'incremental', university_key: university }, 'Hızlı güncelleme başlatıldı.')}>
                        Hızlı güncelleme
                    </Button>
                    <Button secondary icon={Play} disabled={busy || active || !controlsReady} onClick={() => action('/scraper/start', { mode: 'full', university_key: university, force_exams: true }, 'Tam keşif ve doğrulama taraması başlatıldı.')}>
                        Yeni tam tarama
                    </Button>
                    <Button secondary icon={Pause} disabled={busy || !active || stopping} onClick={() => action('/scraper/stop', {}, 'Duraklatma istendi. Tamamlanan işler korunacak.')}>
                        {stopping ? 'Duraklatılıyor…' : 'Duraklat'}
                    </Button>
                    <Button secondary icon={RefreshCw} disabled={busy || active || !controlsReady || latest?.summary?.engine !== 'durable-v2' || latest?.summary?.complete} onClick={() => action('/scraper/resume', { run_id: latest.id }, 'Kalan ve hatalı işler yeniden işleme alındı.')}>
                        Kaldığı yerden devam et / yeniden dene
                    </Button>
                </div>
                <p className="text-xs text-gray-400 leading-relaxed">Hızlı güncelleme katalog ve site haritasını kontrol eder. Değişmediği doğrulanan dersleri ve sınavları atlar. Değişiklik tarihi bulunmayan veya aktarımı eksik kalan içerikler yeniden incelenir.</p>
            </section>

            <section aria-live="polite" className="xl:col-span-2 bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
                <div className="flex flex-wrap justify-between gap-3">
                    <h2 className="font-semibold text-lg">Canlı ilerleme</h2>
                    <span className={`inline-flex items-center gap-2 text-sm ${active ? 'text-emerald-300' : 'text-gray-400'}`}>
                        {active ? <LoaderCircle size={16} className="animate-spin" /> : <Activity size={16} />}
                        {stopping ? 'Duraklatılıyor' : active ? 'Tarama çalışıyor' : latest ? statuses[latest.status] || latest.status : 'Henüz tarama yok'}
                    </span>
                </div>
                <div className="h-2 bg-white/5 rounded-full overflow-hidden"><div className="h-full bg-primary transition-all" style={{ width: `${percent}%` }} /></div>
                <p className="text-sm text-gray-400">Keşfedilen {number(queue.total)} işin {number(finished)} tanesi işlendi. Keşif sürdükçe toplam artabilir; işlenmiş olması eksiksiz olduğu anlamına gelmez.</p>
                <p className="text-sm text-sky-200">Ders tablosu aktarılan bölüm: {number(queue.by_kind?.department?.done)} / {number(queue.by_kind?.department?.total)}. Üniversite ve bölüm keşfinden sonra her dersin sınavları ve soruları tamamlanır; ardından diğer derse geçilir.</p>
                <p className="text-sm text-amber-200">Uyarıyla işlenen sınav: {number(progress.warning_exams)}. Bu sınavlar bekletilmez; kaynakta bulunan sorular kaydedilir.</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                    {[
                        ['İşlendi', queue.done, 'text-emerald-300'], ['Bekleyen', (queue.pending || 0) + (queue.running || 0), 'text-sky-300'],
                        ['Hatalı', queue.failed, 'text-rose-300'], ['Kaynak eksik', queue.unavailable, 'text-amber-300']
                    ].map(([label,value,color]) => <div key={label} className="bg-black/20 rounded-xl p-3"><div className={`text-xl font-bold ${color}`}>{number(value)}</div><div className="text-gray-400 mt-1">{label}</div></div>)}
                </div>
                {active && progress.current && <div className="rounded-xl bg-primary/10 border border-primary/20 p-4 text-sm">
                    <div className="text-primary mb-1">{kinds[progress.current.kind] || progress.current.kind}</div>
                    <div className="font-semibold break-words">{progress.current.label}</div>
                    {progress.current.url && <a href={progress.current.url} target="_blank" rel="noreferrer" className="text-xs text-gray-400 break-all">{progress.current.url}</a>}
                </div>}
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-gray-400">
                    <span>Aktarılan sınav: {number(progress.imported_exams)}</span>
                    {progress.fast_update && <span>Değişmeyen: {number(progress.unchanged_courses)} ders, {number(progress.unchanged_exams)} sınav</span>}
                    <span>Kaynak tekrar kullanımı: {number(progress.cache_hits)}</span>
                    <span>Son güncelleme: {date(updatedAt)}</span>
                </div>
                {progress.source_retry_at && <div className="text-sm text-amber-200">Kaynak doğrulaması bekleniyor. Sonraki otomatik deneme {date(progress.source_retry_at)}.</div>}
                {latest?.error_message && <div className="flex gap-2 text-sm text-amber-200"><AlertTriangle size={17} className="shrink-0 mt-1" /><span>{latest.error_message}</span></div>}
            </section>
        </div>

        <details onToggle={event => setQualityOpen(event.currentTarget.open)} className="bg-dark-2 rounded-2xl border border-white/5 p-6">
            <summary className="cursor-pointer font-semibold">Veri sağlığı ve kaynak kapsamı</summary>
            {qualityError && <p role="alert" className="mt-4 text-sm text-amber-200">{qualityError}</p>}
            {!quality && !qualityError && <p role="status" className="mt-4 text-sm text-gray-400">Veri sağlığı hesaplanıyor…</p>}
            {quality && <div className="mt-4 space-y-4">
            <p className="text-sm text-gray-400">Sayılar sitedeki güncel verilerden hesaplanır. Cevabı belirsiz sorular da yayında gösterilir.</p>
            {quality.documents.access_errors > 0 && <p className="text-sm text-amber-200">{number(quality.documents.access_errors)} kaynak sayfasında son erişim denemesi başarısız. Kaynak açıldığında bekleyen taramayı kaldığı yerden devam ettirin.</p>}
            {quality.exams.count_mismatches > 0 && <p className="text-sm text-amber-200">Bazı sınavların kayıtlı soru sayısı, mevcut soru sayısıyla eşleşmiyor. Sorun devam ederse ilgili üniversitede tam tarama başlatın.</p>}
            <div className="grid md:grid-cols-4 gap-3 text-sm">{[['Cevabı belirsiz • gösterilir',quality.questions.ungraded],['Sorusu olmayan sınav',quality.exams.empty],['Soru sayacı hatası',quality.exams.count_mismatches],['Kaynak arşivi (sayfa)',quality.documents.archived]].map(([label,value])=><div key={label} className="bg-black/20 rounded-xl p-3"><strong className="text-xl">{number(value)}</strong><div className="text-gray-400 mt-1">{label}</div></div>)}</div>
            <div className="overflow-x-auto"><table className="w-full text-sm text-left"><thead className="text-gray-400"><tr><th className="p-2">Üniversite</th><th className="p-2">Dersi bulunan bölüm</th><th className="p-2">Ders</th><th className="p-2">Sınav</th><th className="p-2">Soru</th></tr></thead><tbody>{quality.coverage.map(row=><tr key={row.key} className="border-t border-white/5"><td className="p-2">{row.name}</td><td className="p-2">{number(row.departments_with_courses)} / {number(row.departments)}</td><td className="p-2">{number(row.courses)}</td><td className="p-2">{number(row.exams)}</td><td className="p-2">{number(row.questions)}</td></tr>)}</tbody></table></div>

            </div>}
        </details>
        <details onToggle={event => setJobsOpen(event.currentTarget.open)} className="bg-dark-2 rounded-2xl border border-white/5 p-6"><summary className="cursor-pointer font-semibold">Tarama geçmişi</summary>
            {jobsError && <p role="alert" className="mt-4 text-sm text-amber-200">{jobsError}</p>}
            {!jobs && !jobsError && <p role="status" className="mt-4 text-sm text-gray-400">Tarama geçmişi yükleniyor…</p>}
            {jobs?.length === 0 && <p className="mt-4 text-sm text-gray-400">Henüz tarama kaydı yok.</p>}
            {jobs?.length > 0 && <div className="overflow-x-auto mt-4"><table className="w-full text-sm text-left"><thead className="text-gray-400"><tr><th className="p-2">Başlangıç</th><th className="p-2">Durum</th><th className="p-2">Üniversite</th><th className="p-2">Tamamlanan / toplam</th><th className="p-2">Sonuç / sonraki adım</th><th className="p-2">İşlem</th></tr></thead>
                <tbody>{jobs.map(job => <tr key={job.id} className="border-t border-white/5"><td className="p-2">{date(job.started_at)}</td><td className="p-2">{statuses[job.status] || job.status}</td><td className="p-2">{job.summary?.university_key || 'ALL'}</td><td className="p-2">{number(job.summary?.queue?.done)} / {number(job.summary?.queue?.total)}</td><td className="p-2 text-gray-300 min-w-56">{job.summary?.source_retry_at ? `Otomatik deneme: ${date(job.summary.source_retry_at)}` : job.error_message || (job.summary?.complete ? "Kuyruk tamamlandı." : `${number(job.summary?.queue?.pending)} bekleyen iş`)}</td><td className="p-2"><Button secondary disabled={busy || active || !controlsReady || job.summary?.engine !== 'durable-v2' || job.summary?.complete} onClick={() => action('/scraper/resume', { run_id: job.id }, 'Seçilen tarama devam ettiriliyor.')}>Devam et</Button></td></tr>)}</tbody>
            </table></div>}
        </details>
    </div>
}
