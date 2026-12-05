import { useEffect, useState } from 'react'
import api from './api'
export function downloadCsv(name, rows) {
  const cell = value => { let text = String(value ?? ''); if (/^[\s]*[=+@-]/.test(text)) text = "'" + text; return '"' + text.replaceAll('"', '""') + '"' }
  const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(row => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const money = value => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(value)
const date = value => new Date(value).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })
export default function PaymentLedger({ month, revision }) {
  const [rows, setRows] = useState(null), [error, setError] = useState(''), [page, setPage] = useState(1)
  useEffect(() => {
    const controller = new AbortController(); setRows(null); setError(''); setPage(1)
    api.get('/subscriptions/statistics/payments', { params: { month }, signal: controller.signal, timeout: 15000 })
      .then(({ data }) => { if (!controller.signal.aborted) setRows(data.data) })
      .catch(() => { if (!controller.signal.aborted) setError('Tahsilat detayları alınamadı. Yenile düğmesiyle tekrar deneyin.') })
    return () => controller.abort()
  }, [month, revision])
  const pages = Math.max(1, Math.ceil((rows?.length || 0) / 25))
  function exportRows() { downloadCsv('tahsilatlar-' + month + '.csv', [
    ['Tahsilat tarihi (İstanbul)', 'Kullanıcı ID', 'Ad soyad', 'E-posta', 'Tutar TRY', 'Para birimi', 'iyzico sipariş referansı', 'Abonelik referansı', 'Kayıt ID', 'Ödeme türü'],
    ...rows.map(row => [date(row.paid_at),row.user_id,[row.first_name,row.last_name].filter(Boolean).join(' '),row.email,row.amount.toFixed(2).replace('.',','),row.currency,row.provider_order_id,row.provider_subscription_id,row.id,row.payment_type==='iyzico_oneoff'?'Tek seferlik Premium':'Otomatik abonelik']) ]) }
  return <section className="rounded-2xl border border-white/10 bg-dark-2 p-4 sm:p-5 mt-5">
    <div className="flex flex-wrap justify-between items-center gap-3 mb-4"><div><h3 className="font-semibold">Tahsilat defteri · {month}</h3><p className="text-xs text-gray-400 mt-1">Doğrulanmış canlı ödemeler · {rows?.length ?? '…'} kayıt · {money(rows?.reduce((sum,row) => sum + row.amount,0) || 0)}</p></div>
    <button disabled={!rows?.length} onClick={exportRows} className="border border-white/10 rounded-xl px-3 py-2 text-sm disabled:opacity-40">Dönemin tüm tahsilatlarını CSV indir</button></div>
    {error && <p role="alert" className="text-amber-300">{error}</p>}{!rows && !error && <p role="status">Tahsilatlar yükleniyor…</p>}
    {rows?.length === 0 && <p className="text-gray-400 text-sm">Bu dönemde doğrulanmış canlı tahsilat bulunmuyor.</p>}
    {rows?.length > 0 && <><div className="overflow-x-auto"><table className="w-full text-sm text-left whitespace-nowrap"><thead className="text-xs text-gray-400"><tr>{['Tarih','Kullanıcı','Ödeme türü','Brüt tutar','iyzico sipariş referansı','Abonelik referansı'].map(label => <th className="py-3 pr-5" key={label}>{label}</th>)}</tr></thead><tbody>{rows.slice((page-1)*25,page*25).map(row => <tr className="border-t border-white/10" key={row.id}>
      <td className="py-3 pr-5">{date(row.paid_at)}</td><td className="pr-5">{row.first_name} {row.last_name}<div className="text-xs text-gray-400">{row.email || 'Silinmiş kullanıcı'}</div></td><td className="pr-5 text-xs">{row.payment_type==='iyzico_oneoff'?'Tek seferlik Premium':'Otomatik abonelik'}</td><td className="pr-5 text-emerald-300">{money(row.amount)}</td><td className="pr-5 font-mono text-xs">{row.provider_order_id}</td><td className="font-mono text-xs">{row.provider_subscription_id}</td>
    </tr>)}</tbody></table></div><div className="flex justify-end items-center gap-3 mt-4 text-sm"><button disabled={page<=1} onClick={() => setPage(value=>value-1)}>Önceki</button><span>{page} / {pages}</span><button disabled={page>=pages} onClick={() => setPage(value=>value+1)}>Sonraki</button></div></>}
    <p className="text-xs text-gray-400 leading-5 mt-4">Bu döküm tahsilat mutabakatı içindir. Fatura yerine geçmez. Kart ve T.C. kimlik bilgileri dışa aktarılmaz.</p>
  </section>
}
