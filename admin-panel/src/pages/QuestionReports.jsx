import React, { useEffect, useState } from 'react'
import api from '../api'

const safeImage = value => typeof value === 'string' && value.startsWith('https://')

export default function QuestionReports() {
    const [page, setPage] = useState(1)
    const [data, setData] = useState(null)
    const [selected, setSelected] = useState(null)
    const [answer, setAnswer] = useState('')
    const [error, setError] = useState('')
    const [notice, setNotice] = useState('')
    const [busy, setBusy] = useState(false)
    const [revision, setRevision] = useState(0)

    useEffect(() => {
        const controller = new AbortController()
        api.get('/question-reports', { params: { page }, signal: controller.signal })
            .then(response => setData(response.data))
            .catch(() => { if (!controller.signal.aborted) setError('Bildirimler yüklenemedi.') })
        return () => controller.abort()
    }, [page, revision])

    function select(report) {
        setSelected(report)
        setAnswer(report.options.some(option => option.label === report.correct_option && option.selectable) ? report.correct_option : '')
        setError('')
        setNotice('')
    }

    async function review(changeAnswer) {
        setBusy(true)
        setError('')
        try {
            await api.put('/question-reports/' + selected.id, changeAnswer ? { answer, version: selected.version } : {})
            setNotice(changeAnswer ? 'Doğru cevap güncellendi.' : 'Bildirim incelendi olarak işaretlendi.')
            setSelected(null)
            setData(null)
            setRevision(value => value + 1)
        } catch (err) {
            setError(err.response?.data?.error || 'İnceleme kaydedilemedi.')
        } finally {
            setBusy(false)
        }
    }

    function navigate(nextPage) {
        setSelected(null)
        setData(null)
        setError('')
        setPage(nextPage)
    }

    return (
        <div>
            <h1 className="text-2xl font-bold mb-5">Hatalı Soru Bildirimleri</h1>
            {error && <p role="alert" className="text-red-300 mb-4">{error} <button className="underline" onClick={() => { setError(''); setSelected(null); setRevision(value => value + 1) }}>Yenile</button></p>}
            {notice && <p role="status" className="text-emerald-300 mb-4">{notice}</p>}
            <div className="grid gap-4 lg:grid-cols-3">
                <div className="space-y-3">
                    {!data && !error && <p>Yükleniyor…</p>}
                    {data?.reports.length === 0 && <p>Henüz hatalı soru bildirimi yok.</p>}
                    {data?.reports.map(report => (
                        <button key={report.id} aria-pressed={selected?.id === report.id} disabled={busy} onClick={() => select(report)}
                            className="block w-full rounded-xl border border-white/10 bg-dark-2 p-4 text-left hover:border-primary">
                            <strong className="block">{report.exam || 'Soru kaydı bulunamadı'}</strong>
                            <span className="block text-sm text-gray-400">{[report.university, report.department, report.course].filter(Boolean).join(' · ')}</span>
                            <span className="block text-sm mt-2">{report.question_no != null ? 'Soru ' + report.question_no + ' · ' : ''}{report.question_reviewed_at ? 'İncelendi' : 'İnceleme bekliyor'}</span>
                        </button>
                    ))}
                    {data && <div className="flex justify-between gap-2">
                        <button disabled={page <= 1 || busy} onClick={() => navigate(page - 1)} className="disabled:opacity-40">Önceki</button>
                        <button disabled={!data.has_more || busy} onClick={() => navigate(page + 1)} className="disabled:opacity-40">Sonraki</button>
                    </div>}
                </div>
                {selected && <article className="lg:col-span-2 min-w-0 rounded-xl border border-white/10 bg-dark-2 p-5 space-y-4">
                    <dl className="grid gap-3 sm:grid-cols-2">
                        {Object.entries({ Üniversite: selected.university, Bölüm: selected.department, Ders: selected.course, Sınav: selected.exam, Soru: selected.question_no ?? selected.question_id, Bildiren: selected.sender_name }).map(([label, value]) =>
                            <div key={label}><dt className="text-sm text-gray-400">{label}</dt><dd className="break-words">{value ?? '—'}</dd></div>)}
                    </dl>
                    <div><h2 className="font-bold">Kullanıcı bildirimi</h2><p className="whitespace-pre-wrap break-words">{selected.message}</p></div>
                    {selected.question_id && <>
                        <div><h2 className="font-bold">Soru metni</h2><p className="whitespace-pre-wrap break-words">{selected.question_text}</p></div>
                        {selected.media.filter(item => item.choice_index == null && !item.option && safeImage(item.url)).map((item, index) =>
                            <img key={index} className="max-h-64 max-w-full" src={item.url} alt={item.alt || 'Soru görseli'} />)}
                        <fieldset className="space-y-2" disabled={busy}>
                            <legend className="font-bold">Doğru cevap · Mevcut kayıt {selected.correct_option || 'belirsiz'}</legend>
                            {selected.options.map((option, index) => (
                                <label key={index} className="block rounded-lg border border-white/10 p-3 break-words">
                                    <input type="radio" name="correct-answer" className="mr-2" disabled={!option.selectable}
                                        checked={answer === option.label && option.selectable} onChange={() => setAnswer(option.label)} />
                                    {option.label}) {option.text}
                                    {selected.media.filter(item => (item.choice_index != null ? item.choice_index === index : item.option === option.label) && safeImage(item.url)).map((item, key) =>
                                        <img key={key} className="max-h-48 max-w-full mt-2" src={item.url} alt={item.alt || 'Seçenek görseli'} />)}
                                </label>
                            ))}
                        </fieldset>
                    </>}
                    <div className="flex flex-wrap gap-3">
                        <button disabled={busy || !answer} onClick={() => review(true)} className="rounded-lg bg-primary px-4 py-2 disabled:opacity-40">Doğru cevabı kaydet</button>
                        <button disabled={busy} onClick={() => review(false)} className="rounded-lg border border-white/15 px-4 py-2">İncelendi olarak işaretle</button>
                    </div>
                </article>}
            </div>
        </div>
    )
}
