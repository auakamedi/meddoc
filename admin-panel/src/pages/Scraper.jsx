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
    const [quality, setQuality] = useState(null)
    const [coverage, setCoverage] = useState(null)
    const [jobs, setJobs] = useState([])
    const [university, setUniversity] = useState('ALL')
    const [filter, setFilter] = useState('problems')
    const [page, setPage] = useState(1)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [message, setMessage] = useState('')
    const [refreshKey, setRefreshKey] = useState(0)
    const [updatedAt, setUpdatedAt] = useState(null)
    const active = Boolean(summary?.active_job || summary?.active_run)
    const stopping = summary?.active_job?.stopping
    const latest = summary?.latest_run
    const progress = latest?.summary || {}
    const queue = coverage?.queue || progress.queue || {}
    const finished = (queue.done || 0) + (queue.failed || 0) + (queue.unavailable || 0)
    const percent = queue.total ? Math.min(100, Math.round(finished / queue.total * 100)) : 0

    useEffect(() => {
        let cancelled = false
        let loading = false
        async function load() {
            if (loading) return
            loading = true
            try {
                const [s, c, q, j, health] = await Promise.all([
                    api.get('/scraper/summary'), api.get('/scraper/config'),
                    api.get('/scraper/coverage', { params: { status: filter, page } }),
                    api.get('/scraper/jobs'), api.get('/scraper/quality')
                ])
                if (cancelled) return
                setSummary(s.data); setConfig(c.data); setCoverage(q.data)
                setJobs(j.data.jobs || []); setQuality(health.data); setUpdatedAt(new Date())
            } catch (err) {
                if (!cancelled) setError(err.response?.data?.error || 'Tarama durumu alınamadı. Yenile düğmesiyle tekrar deneyin.')
            } finally { loading = false }
        }
        load()
        const timer = setInterval(() => { if (!document.hidden) load() }, 5000)
        return () => { cancelled = true; clearInterval(timer) }
    }, [filter, page, refreshKey])

    async function action(path, payload, success) {
        setBusy(true); setError(''); setMessage('')
        try {
            await api.post(path, payload)
            setMessage(success)
            setRefreshKey(value => value + 1)
        } catch (err) { setError(err.response?.data?.error || 'İşlem tamamlanamadı.') }
        finally { setBusy(false) }
    }

    const cards = [
        ['Üniversite', summary?.tracked_universities, School], ['Bölüm', summary?.tracked_departments, Database],
        ['Ders', summary?.tracked_courses, BookOpen], ['Sınav', summary?.tracked_exams, FileText], ['Soru', summary?.tracked_questions, CheckCircle2]
    ]
    return <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
                <h1 className="text-2xl font-bold">Scraper Kontrolü</h1>
                <p className="text-gray-400 mt-2 max-w-3xl">Kaynak kataloğunu kontrol edin ve yeni veya değişen içerikleri aktarın.</p>
                <div className="flex flex-wrap gap-3 mt-2">{['auzef','anadolu-aof','ataturk-aof','ankuzef'].map(root => <a key={root} href={'https://lolonolo.com/' + root + '/'} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary text-sm">{root.toUpperCase()} <ExternalLink size={13} /></a>)}</div>
            </div>
            <Button secondary icon={RefreshCw} onClick={() => setRefreshKey(value => value + 1)}>Yenile</Button>
        </div>

        {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-200 p-4">{error}</div>}
        {message && <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-200 p-4">{message}</div>}

        <div className="grid grid-cols-2 xl:grid-cols-5 gap-4">
            {cards.map(([label, value, Icon]) => <div key={label} className="bg-dark-2 rounded-2xl border border-white/5 p-5">
                <Icon size={20} className="text-primary mb-3" /><div className="text-3xl font-bold">{number(value)}</div><div className="text-gray-400 text-sm mt-1">{label}</div>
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
                    <Button icon={Play} disabled={busy || active || !config} onClick={() => action('/scraper/start', { mode: 'incremental', university_key: university }, 'Hızlı güncelleme başlatıldı.')}>
                        Hızlı güncelleme
                    </Button>
                    <Button secondary icon={Play} disabled={busy || active || !config} onClick={() => action('/scraper/start', { mode: 'full', university_key: university, force_exams: true }, 'Tam keşif ve doğrulama taraması başlatıldı.')}>
                        Yeni tam tarama
                    </Button>
                    <Button secondary icon={Pause} disabled={busy || !active || stopping} onClick={() => action('/scraper/stop', {}, 'Duraklatma istendi. Tamamlanan işler korunacak.')}>
                        {stopping ? 'Duraklatılıyor…' : 'Duraklat'}
                    </Button>
                    <Button secondary icon={RefreshCw} disabled={busy || active || latest?.summary?.engine !== 'durable-v2' || latest?.summary?.complete} onClick={() => action('/scraper/resume', { run_id: latest.id }, 'Kalan ve hatalı işler yeniden işleme alındı.')}>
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
                    <span>Site haritası: {number(coverage?.source_pages)} adres</span>
                    <span>Aktarılan sınav: {number(progress.imported_exams)}</span>
                    {progress.fast_update && <span>Değişmeyen: {number(progress.unchanged_courses)} ders, {number(progress.unchanged_exams)} sınav</span>}
                    <span>Kaynak tekrar kullanımı: {number(progress.cache_hits)}</span>
                    <span>Son güncelleme: {date(updatedAt)}</span>
                </div>
                {latest?.error_message && <div className="flex gap-2 text-sm text-amber-200"><AlertTriangle size={17} className="shrink-0 mt-1" /><span>{latest.error_message}</span></div>}
            </section>
        </div>

        <section className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
            <div className="flex flex-wrap justify-between gap-3 items-center">
                <h2 className="font-semibold text-lg">Kapsam ve eksikler</h2>
                <select aria-label="İş durumu filtresi" value={filter} onChange={e => { setFilter(e.target.value); setPage(1) }} className="rounded-xl border border-white/10 bg-dark-3 px-3 py-2 text-sm">
                    <option value="problems">Uyarılar ve hatalar</option><option value="pending">Bekleyenler</option><option value="running">Çalışan iş</option><option value="done">Tamamlananlar</option><option value="all">Tüm işler</option>
                </select>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-sm text-left"><thead className="text-gray-400 border-b border-white/10"><tr><th className="p-3">Tür / kaynak</th><th className="p-3">Durum</th><th className="p-3">Deneme</th><th className="p-3">Açıklama</th></tr></thead>
                    <tbody>{(coverage?.tasks || []).map(task => <tr key={task.id} className="border-b border-white/5 align-top">
                        <td className="p-3 min-w-56"><div className="text-primary text-xs mb-1">{kinds[task.kind] || task.kind}</div><div>{task.course_name || task.department_name || task.title}</div>{task.source_url && <a className="text-xs text-gray-400 break-all" href={task.source_url} target="_blank" rel="noreferrer">{task.source_url}</a>}</td>
                        <td className="p-3 whitespace-nowrap">{task.status === 'done' && task.last_error ? 'Uyarıyla işlendi' : statuses[task.status] || task.status}</td><td className="p-3">{task.attempts}</td><td className="p-3 text-gray-300 min-w-64">{task.last_error || '—'}</td>
                    </tr>)}</tbody>
                </table>
                {!coverage?.tasks?.length && <p className="text-gray-400 py-6 text-sm">Bu filtrede iş bulunmuyor. Tarama sürüyorsa sonuçlar otomatik güncellenir.</p>}
            </div>
            <div className="flex justify-between items-center text-sm text-gray-400">
                <span>{number(coverage?.total)} kayıt · Sayfa {page}</span>
                <div className="flex gap-2"><Button secondary disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Önceki</Button><Button secondary disabled={page * 5 >= (coverage?.total || 0)} onClick={() => setPage(p => p + 1)}>Sonraki</Button></div>
            </div>
        </section>

        {quality && <section className="bg-dark-2 rounded-2xl border border-white/5 p-6 space-y-4">
            <h2 className="font-semibold text-lg">Veri sağlığı ve kaynak kapsamı</h2>
            <p className="text-sm text-gray-400">Bu sayılar yayından çıkarılan soru sayısı değildir. Cevabı belirsiz veya kaynak kanıtı eksik kayıtlar da gösterilir. Kaynak arşivi, katalog ve ders sayfalarının da kopyalarını içerir.</p>
            <div className="grid md:grid-cols-4 gap-3 text-sm">{[['Cevabı belirsiz • gösterilir',quality.questions.ungraded],['Kaynak kanıtı yenilenecek',quality.questions.without_source_record],['Soru sayacı hatası',quality.exams.count_mismatches],['Kaynak arşivi (sayfa)',quality.documents.archived]].map(([label,value])=><div key={label} className="bg-black/20 rounded-xl p-3"><strong className="text-xl">{number(value)}</strong><div className="text-gray-400 mt-1">{label}</div></div>)}</div>
            <div className="overflow-x-auto"><table className="w-full text-sm text-left"><thead className="text-gray-400"><tr><th className="p-2">Üniversite</th><th className="p-2">Dersi bulunan bölüm</th><th className="p-2">Ders</th><th className="p-2">Sınav</th><th className="p-2">Soru</th></tr></thead><tbody>{quality.coverage.map(row=><tr key={row.key} className="border-t border-white/5"><td className="p-2">{row.name}</td><td className="p-2">{number(row.departments_with_courses)} / {number(row.departments)}</td><td className="p-2">{number(row.courses)}</td><td className="p-2">{number(row.exams)}</td><td className="p-2">{number(row.questions)}</td></tr>)}</tbody></table></div>
            <details><summary className="cursor-pointer text-sm">Tüm uyarı türleri ve çözüm geçmişi</summary><div className="overflow-x-auto"><table className="w-full text-xs text-left mt-3"><thead className="text-gray-400"><tr><th className="p-2">Tür</th><th className="p-2">Geçmiş kayıt</th><th className="p-2">Çözülen</th><th className="p-2">Bekleyen iş</th></tr></thead><tbody>{quality.issues.map(row=><tr key={row.issue_code} className="border-t border-white/5"><td className="p-2">{row.issue_code}</td><td className="p-2">{number(row.historical)}</td><td className="p-2">{number(row.resolved)}</td><td className="p-2">{number(row.open)}</td></tr>)}</tbody></table></div></details>
        </section>}
        <details className="bg-dark-2 rounded-2xl border border-white/5 p-6"><summary className="cursor-pointer font-semibold">Tarama geçmişi</summary>
            <div className="overflow-x-auto mt-4"><table className="w-full text-sm text-left"><thead className="text-gray-400"><tr><th className="p-2">Başlangıç</th><th className="p-2">Durum</th><th className="p-2">Üniversite</th><th className="p-2">Doğrulanan / toplam</th><th className="p-2">İşlem</th></tr></thead>
                <tbody>{jobs.map(job => <tr key={job.id} className="border-t border-white/5"><td className="p-2">{date(job.started_at)}</td><td className="p-2">{statuses[job.status] || job.status}</td><td className="p-2">{job.summary?.university_key || 'ALL'}</td><td className="p-2">{number(job.summary?.queue?.done)} / {number(job.summary?.queue?.total)}</td><td className="p-2"><Button secondary disabled={busy || active || job.summary?.engine !== 'durable-v2' || job.summary?.complete} onClick={() => action('/scraper/resume', { run_id: job.id }, 'Seçilen tarama devam ettiriliyor.')}>Devam et</Button></td></tr>)}</tbody>
            </table></div>
        </details>
    </div>
}
