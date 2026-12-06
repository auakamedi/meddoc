import { useEffect, useState } from 'react'
import { RefreshCw, TrendingUp, Users, Wallet, UserPlus } from 'lucide-react'
import api from './api'
import PaymentLedger, { downloadCsv } from './PaymentLedger'

const money = value => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(Number(value || 0))
const number = value => new Intl.NumberFormat('tr-TR').format(value || 0)
const signed = value => (value > 0 ? '+' : '') + number(value)
const monthLabel = month => new Date(month + '-01T12:00:00+03:00').toLocaleDateString('tr-TR', { month: 'long', year: 'numeric', timeZone: 'Europe/Istanbul' })

function Metric({ title, value, detail, icon: Icon, accent = 'text-primary' }) {
  return (
    <article className="min-w-0 rounded-2xl border border-white/10 bg-dark-2 p-4 sm:p-5">
      <div className="flex justify-between items-start gap-3 mb-3">
        <h3 className="text-sm text-gray-300">{title}</h3>
        <Icon size={19} className={accent + ' shrink-0'} aria-hidden="true" />
      </div>
      <p className={'text-2xl font-bold break-words ' + accent}>{value}</p>
      <p className="text-xs text-gray-400 mt-2 leading-5">{detail}</p>
    </article>
  )
}

export default function SubscriptionStatistics({ revision }) {
  const [statistics, setStatistics] = useState(null)
  const [selectedMonth, setSelectedMonth] = useState('')
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [fetching, setFetching] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    async function load() {
      if (pending || document.hidden || controller.signal.aborted) return
      pending = true
      setFetching(true)
      try {
        const { data } = await api.get('/subscriptions/statistics', { signal: controller.signal, timeout: 15000 })
        if (controller.signal.aborted) return
        setStatistics(data)
        setSelectedMonth(previous => data.months.some(row => row.month === previous) ? previous : data.months.at(-1)?.month || '')
        setError('')
      } catch {
        if (!controller.signal.aborted) setError('İstatistikler güncellenemedi.')
      } finally {
        pending = false
        if (!controller.signal.aborted) setFetching(false)
      }
    }
    load()
    const timer = setInterval(load, 30000)
    document.addEventListener('visibilitychange', load)
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', load) }
  }, [revision, refresh])

  const selected = statistics?.months.find(row => row.month === selectedMonth)
  const summary = statistics?.summary
  const maxRevenue = Math.max(0, ...(statistics?.months.map(row => row.revenue) || []))

  return (
    <section aria-labelledby="subscriptionStatisticsTitle" className="mb-10">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-4">
        <div>
          <h2 id="subscriptionStatisticsTitle" className="text-lg font-bold">Abonelik ve Muhasebe</h2>
          <p className="text-sm text-gray-400 mt-1">{statistics ? 'Son güncelleme ' + new Date(statistics.updated_at).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul' }) : 'Veriler yükleniyor…'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {statistics && <button type="button" className="border border-white/10 rounded-xl px-3 py-2 text-sm" onClick={() => downloadCsv("abonelik-aylik-ozet.csv", [ ["Ay", "Ödeme yapan", "Yeni ödeyen", "Tahsilat adedi", "Brüt tahsilat TRY", "Premiumu biten", "Ücretli premiumu biten", "Yenilemesi duran", "Admin erişim iptali"], ...statistics.months.map(row => [row.month,row.paying_users,row.new_payers,row.payments,row.revenue,row.ended_users,row.ended_paid,row.renewal_stops,row.admin_revocations]) ])}>Aylık özet CSV</button>}
          {statistics && <label className="text-sm text-gray-300 flex items-center gap-2">Dönem
            <select aria-label="İstatistik ayı" value={selectedMonth} onChange={event => setSelectedMonth(event.target.value)} className="min-w-0 bg-dark-2 border border-white/10 rounded-xl p-2">
              {[...statistics.months].reverse().map(row => <option key={row.month} value={row.month}>{monthLabel(row.month)}</option>)}
            </select>
          </label>}
          <button type="button" disabled={fetching} onClick={() => setRefresh(value => value + 1)} className="inline-flex items-center gap-2 p-2 text-sm"><RefreshCw size={16} aria-hidden="true" />Yenile</button>
        </div>
      </div>
      {error && <p role="status" className="text-amber-300 text-sm mb-4">{error} {statistics ? 'Son alınan veriler gösteriliyor.' : 'Yenile düğmesiyle tekrar deneyebilirsin.'}</p>}
      {selected && summary && <>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-4">
          <Metric title="Aylık brüt tahsilat" value={money(selected.revenue)} detail={'Önceki aya göre ' + (selected.revenue_change > 0 ? '+' : '') + money(selected.revenue_change)} icon={Wallet} accent="text-emerald-300" />
          <Metric title="Ödeme yapan aboneler" value={number(selected.paying_users)} detail={'Önceki aya göre ' + signed(selected.subscriber_change) + ' kişi' + (selected.subscriber_change_percent == null ? '' : ' · %' + number(selected.subscriber_change_percent))} icon={Users} />
          <Metric title="İlk kez ödeme yapanlar" value={number(selected.new_payers)} detail="İlk doğrulanmış ödemesi bu ay olan kişiler" icon={UserPlus} accent="text-sky-300" />
          <Metric title="Başarılı tahsilatlar" value={number(selected.payments)} detail={number(selected.renewal_payments) + ' tekrar ödeme · ' + (selected.payments ? money(selected.revenue / selected.payments) : money(0)) + ' ortalama'} icon={TrendingUp} accent="text-amber-300" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-4">
          <Metric title="Premiumu sona eren kişiler" value={number(selected.ended_users)} detail={number(selected.ended_paid) + ' ücretli üyelik · fiilî erişim bitişine göre'} icon={Users} accent="text-rose-300" />
          <Metric title="Yenilemesi durdurulan kişiler" value={number(selected.renewal_stops)} detail="Bu ay kapanan, ücretli dönemi bulunan iyzico abonelikleri" icon={Users} accent="text-amber-300" />
          <Metric title="Admin tarafından erişimi kesilen" value={number(selected.admin_revocations)} detail="Canlı iyzico üyeliğinde anında erişim iptali" icon={Users} accent="text-rose-300" />
          <Metric title="Ödeyen başına tahsilat" value={money(selected.paying_users ? selected.revenue / selected.paying_users : 0)} detail="Seçili ayın brüt tahsilatı / benzersiz ödeme yapan kişi" icon={Wallet} accent="text-sky-300" />
        </div>
        <p className="text-xs text-gray-400 leading-5 mb-5">Canlı iyzico ödemeleri tahsilat tarihine göre hesaplanır. Sandbox ve yönetici tarafından verilen erişimler hasılata dahil edilmez. Komisyon, vergi, iadeler ve banka aktarımı bu sistemde doğrulanmadığı için net kazanç hesaplanmaz. Muhasebe mutabakatını iyzico ekstreleriyle tamamlayın. İçinde bulunduğumuz ay bugüne kadardır; önceki ayın tamamıyla karşılaştırılır.</p>
        {summary.undated_payments > 0 && <p role="status" className="text-sm text-amber-300 mb-5">Tahsilat tarihi doğrulanmamış {number(summary.undated_payments)} ödeme ({money(summary.undated_amount)}) aylık toplamlara dağıtılmadı. İlgili abonelikte “iyzico ile Eşitle” işlemi tarihleri günceller.</p>}
        <div className="rounded-2xl border border-white/10 bg-dark-2 p-4 sm:p-5 mb-5">
          <h3 className="font-semibold mb-4">Şu anki abonelik durumu</h3>
          <dl className="grid grid-cols-2 lg:grid-cols-4 gap-5">
            {[
              ['Aktif Premium', summary.active_premium], ['iyzico Premium', summary.active_paid],
              ['Admin tarafından Premium', summary.active_manual], ['Otomatik yenileme açık', summary.auto_renewing],
              ['Tek seferlik Premium', summary.one_time], ['Yenileme durmuş', summary.renewal_stopped], ['3 gün içinde bitecek', summary.expiring_soon],
              ['Ek erişim süresinde', summary.in_grace], ['Tahsilatı bekleyen', summary.unpaid_memberships]
            ].map(([label, value]) => <div key={label}><dt className="text-xs text-gray-400 leading-5">{label}</dt><dd className="text-xl font-bold mt-1">{number(value)}</dd></div>)}
          </dl>
        </div>
        <div className="rounded-2xl border border-white/10 bg-dark-2 p-4 sm:p-5">
          <h3 className="font-semibold mb-2">Aylık abonelik hareketleri</h3>
          <p className="text-xs text-gray-400 mb-4 leading-5">İptal talebi ve erişim bitişi ayrı sayılır. Aylık yenilemeli aboneliklerde 3 gün, tek seferlik Premiumda 1 gün ek erişim uygulanır. Ek erişim bittiğinde Premium sona ermiş sayılır. Admin erişimlerinin süresi dolması da toplam bitişe dahildir. Aynı ayda aynı kişi bir kez sayılır. Geçmişe ait tekrar açma ve yenileme işlemleri mevcut kayıtların tarihleriyle sınırlıdır.</p>
          {maxRevenue > 0 && <figure aria-label="Son 12 ayın brüt tahsilat grafiği" className="mb-5">
            <div className="flex items-end gap-1 sm:gap-2 h-32" aria-hidden="true">
              {statistics.months.map(row => <div key={row.month} className="flex-1 flex flex-col justify-end min-w-0 h-full gap-2" title={monthLabel(row.month) + ' · ' + money(row.revenue)}>
                <div className="rounded-t bg-primary" style={{ height: (row.revenue / maxRevenue * 100) + '%' }} />
                <span className="text-[10px] text-center text-gray-400">{row.month.slice(5)}</span>
              </div>)}
            </div>
          </figure>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left whitespace-nowrap">
              <caption className="sr-only">Aylara göre ödeyen kişi sayısı ve brüt Premium tahsilatı</caption>
              <thead className="text-xs text-gray-400 border-b border-white/10"><tr>
                {['Ay', 'Ödeme yapan', 'Aylık fark', 'Yeni ödeyen', 'Tahsilat adedi', 'Brüt tahsilat', 'Premiumu biten', 'Ücretli biten', 'Yenilemesi duran', 'Admin erişim iptali'].map(label => <th key={label} className="py-3 pr-5 font-medium">{label}</th>)}
              </tr></thead>
              <tbody>{[...statistics.months].reverse().map(row => <tr key={row.month} className={'border-b border-white/5 ' + (row.month === selectedMonth ? 'bg-primary/10' : '')}>
                <th scope="row" className="py-3 pr-5 font-medium">{monthLabel(row.month)}</th>
                <td className="pr-5">{number(row.paying_users)}</td>
                <td className={'pr-5 ' + (row.subscriber_change < 0 ? 'text-rose-300' : row.subscriber_change > 0 ? 'text-emerald-300' : 'text-gray-400')}>{signed(row.subscriber_change)}</td>
                <td className="pr-5">{number(row.new_payers)}</td><td className="pr-5">{number(row.payments)}</td><td className="pr-5">{money(row.revenue)}</td><td className="pr-5">{number(row.ended_users)}</td><td className="pr-5">{number(row.ended_paid)}</td><td className="pr-5">{number(row.renewal_stops)}</td><td>{number(row.admin_revocations)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </div>
        <PaymentLedger month={selectedMonth} revision={statistics.updated_at} />
      </>}
    </section>
  )
}
