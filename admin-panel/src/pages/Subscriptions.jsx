import React, { useEffect, useState } from 'react'
import { Clock, Edit, Plus, ToggleLeft, ToggleRight, Trash2, X } from 'lucide-react'
import api from '../api'
import { useSearchParams } from 'react-router-dom'

export default function Subscriptions() {
    const [plans, setPlans] = useState([])
    const [subscriptions, setSubscriptions] = useState([])
    const [loading, setLoading] = useState(true)
    const [editPlan, setEditPlan] = useState(null)
    const [planForm, setPlanForm] = useState({})
    const [params, setParams] = useSearchParams()
    const search = params.get('search') || ''
    const page = Math.max(1, Number(params.get('page')) || 1)
    const [searchInput, setSearchInput] = useState(search)
    const [totalPages, setTotalPages] = useState(1)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        loadData()
        const timer=setInterval(() => {if(!document.hidden)loadData(true)},30000)
        return () => clearInterval(timer)
    }, [page, search])
    useEffect(() => { setSearchInput(search) }, [search])

    async function loadData(silent=false) {
        if(!silent)setLoading(true)
        setError('')
        try {
            const [plansRes, subsRes] = await Promise.all([
                api.get('/plans'),
                api.get('/subscriptions', { params: { page, search } })
            ])
            setPlans(plansRes.data || [])
            setSubscriptions(subsRes.data?.data || [])
            setTotalPages(subsRes.data?.totalPages || 1)
        } catch (err) {
            console.error(err)
            setError('Abonelik listesi yüklenemedi.')
        } finally {
            setLoading(false)
        }
    }

    async function managePayment(subscription, action) {
        const messages = {
            'cancel-renewal': 'Otomatik yenileme durdurulsun mu? Premium erişim ödenen dönemin sonuna kadar devam eder.',
            'restore-access': 'Kalan ücretli süre için Premium erişimi geri açılacak. Devam edilsin mi?',
            'cancel-access': 'Otomatik yenileme durdurulacak ve Premium erişim hemen sona erecek. Bu işlem ödeme iadesi başlatmaz. Devam edilsin mi?'
        }
        if (messages[action] && !window.confirm(messages[action])) return
        setBusy(true)
        try {
            await api.post('/subscriptions/' + subscription.id + '/' + action)
            await loadData()
        } catch (err) {
            alert(err.response?.data?.error || 'Abonelik işlemi tamamlanamadı.')
        } finally {
            setBusy(false)
        }
    }

    function paymentLabel(subscription) {
        const status = getSubscriptionStatus(subscription)
        if (subscription.provider === 'iyzico_oneoff') return 'iyzico · Tek seferlik Premium'
        if (subscription.source === 'iyzico') return 'iyzico · Otomatik abonelik'
        if (subscription.provider === 'admin') return 'Admin tarafından Premium'
        return subscription.plan
    }

    function paymentActions(subscription) {
        if (subscription.source === 'oneoff') return (
            <div className="flex flex-wrap justify-end gap-3 text-xs">
                <span className="text-gray-400">Tek ödeme · Yenileme yok</span>
                {subscription.can_restore && <button disabled={busy} onClick={() => managePayment(subscription,'restore-access')} className="text-emerald-400">Kalan Ücretli Süreyi Geri Aç</button>}
                {getSubscriptionStatus(subscription)==='active' && <button disabled={busy} onClick={() => managePayment(subscription,'cancel-access')} className="text-red-400">Erişimi Hemen İptal Et</button>}
            </div>
        )
        if (subscription.source !== 'iyzico') return null
        return (
            <div className="flex flex-wrap justify-end gap-3 text-xs">
                <span className="text-gray-400">{subscription.auto_renew ? 'Yenileme açık' : 'Yenileme kapalı'}</span>
                <button disabled={busy} onClick={() => managePayment(subscription, 'sync')} className="text-primary disabled:opacity-50">iyzico ile Eşitle</button>
                {subscription.can_restore && <button disabled={busy} onClick={() => managePayment(subscription, 'restore-access')} className="text-emerald-400 disabled:opacity-50">Erişimi Geri Aç</button>}
                {subscription.can_cancel && <button disabled={busy} onClick={() => managePayment(subscription, 'cancel-renewal')} className="text-amber-400 disabled:opacity-50">Yenilemeyi Durdur</button>}
                {getSubscriptionStatus(subscription) === 'active' && <button disabled={busy} onClick={() => managePayment(subscription, 'cancel-access')} className="text-red-400 disabled:opacity-50">Aboneliği Hemen İptal Et</button>}
            </div>
        )
    }

    async function togglePlan(id) {
        const plan = plans.find((p) => p.id === id)
        if (!plan) return
        try {
            await api.put(`/plans/${id}`, { is_active: !plan.is_active })
            loadData()
        } catch (err) {
            console.error(err)
        }
    }

    function openEditPlan(plan) {
        setPlanForm({ ...plan })
        setEditPlan(plan.id ? 'edit' : 'add')
    }

    function openAddPlan() {
        setPlanForm({ name: '', monthly_price: '', daily_free_minutes: 10, is_active: true })
        setEditPlan('add')
    }

    async function savePlan() {
        try {
            if (editPlan === 'add') {
                await api.post('/plans', planForm)
            } else {
                await api.put(`/plans/${planForm.id}`, planForm)
            }
            setEditPlan(null)
            loadData()
        } catch (err) {
            alert(err.response?.data?.error || 'Hata')
        }
    }

    async function updateSubscription(id, updates) {
        try {
            await api.put(`/subscriptions/${id}`, updates)
            if (updates.status === 'cancelled') {
                alert('Abonelik iptal edildi.')
            } else if (updates.status === 'active') {
                alert('Abonelik güncellendi.')
            }
            loadData()
        } catch (err) {
            console.error(err)
            alert(err.response?.data?.error || 'Abonelik güncellenemedi.')
        }
    }

    async function continueSubscription(id) {
        if (!window.confirm('Bu kullanıcı için premium abonelik bugünden itibaren 1 ay daha devam ettirilecek. Onaylıyor musunuz?')) return
        try {
            await updateSubscription(id, {
                status: 'active'
            })
        } catch (err) {
            console.error(err)
        }
    }

    async function deleteSubscription(id) {
        if (!window.confirm('Bu süresi dolmuş abonelik kaydı kalıcı olarak silinecek. Devam edilsin mi?')) return
        try {
            await api.delete(`/subscriptions/${id}`)
            loadData()
        } catch (err) {
            alert(err.response?.data?.error || 'Abonelik silinemedi.')
        }
    }

    function getSubscriptionStatus(subscription) {
        const status = String(subscription?.status || '').toLowerCase()
        if (status === 'revoked' || status === 'expired') return status
        if (subscription.source !== 'iyzico' && ['cancelled', 'canceled'].includes(status)) return 'cancelled'
        const paidEnd = subscription?.end_date ? new Date(subscription.end_date).getTime() : null
        const endDate = subscription.access_end_date ? new Date(subscription.access_end_date).getTime() : paidEnd && subscription.provider === 'iyzico_oneoff' && status === 'active' ? paidEnd + 24 * 60 * 60 * 1000 : paidEnd
        if (endDate && endDate <= Date.now()) {
            return 'expired'
        }
        if (endDate && endDate > Date.now()) {
            return 'active'
        }
        return status || 'cancelled'
    }

    function statusLabel(status) {
        return { active: 'Aktif', expired: 'Süresi dolmuş', pending: 'Ödeme bekleniyor', cancelled: 'İptal edildi', revoked: 'Erişim iptal edildi' }[status] || 'İptal'
    }

    if (loading) {
        return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
    }

    return (
        <div>
            <div className="mb-8">
                <h1 className="text-2xl font-bold">Abonelik Yönetimi</h1>
                <p className="text-gray-400 mt-1">Plan yönetimi ve abonelik listesi</p>
            </div>


            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
                <h2 className="text-lg font-bold">Planlar</h2>
                <button onClick={openAddPlan} className="flex items-center justify-center gap-2 bg-primary hover:bg-primary/80 text-white font-semibold px-4 py-2 rounded-xl text-sm transition-all w-full sm:w-auto">
                    <Plus size={16} /> Yeni Plan
                </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-10">
                {plans.map((plan) => (
                    <div key={plan.id} className={`bg-dark-2 rounded-2xl border p-6 ${plan.is_active ? 'border-primary/30' : 'border-white/5 opacity-60'}`}>
                        <div className="flex items-center justify-between mb-4">
                            <span className="font-bold text-lg">{plan.name}</span>
                            <button onClick={() => togglePlan(plan.id)}>
                                {plan.is_active ? <ToggleRight size={24} className="text-primary" /> : <ToggleLeft size={24} className="text-gray-500" />}
                            </button>
                        </div>
                        <div className="text-3xl font-bold text-primary mb-1">₺{parseFloat(plan.monthly_price).toFixed(2)}</div>
                        <div className="text-sm text-gray-400 mb-4">/ ay</div>
                        <div className="text-sm text-gray-400 flex items-center gap-2 mb-4">
                            <Clock size={14} /> Günlük {plan.daily_free_minutes} dk ücretsiz
                        </div>
                        <button onClick={() => openEditPlan(plan)} className="w-full py-2 rounded-xl border border-white/10 text-gray-400 hover:text-white hover:border-white/20 transition-all text-sm">
                            <Edit size={14} className="inline mr-1" /> Düzenle
                        </button>
                    </div>
                ))}
                {plans.length === 0 && (
                    <div className="col-span-3 text-center py-8 text-gray-400">Henüz plan oluşturulmamış.</div>
                )}
            </div>

            <h2 className="text-lg font-bold mb-2">Abonelik Listesi</h2>
            <form className="mb-4 flex gap-2" onSubmit={event => {
                event.preventDefault()
                setParams(searchInput.trim() ? { search: searchInput.trim() } : {})
            }}>
                <input aria-label="Abonelik ara" value={searchInput} onChange={event => setSearchInput(event.target.value)} placeholder="İsim veya e-posta ile ara" className="min-w-0 flex-1 rounded-xl bg-dark-2 border border-white/10 px-4 py-2" />
                <button className="rounded-xl bg-primary px-4 py-2">Ara</button>
            </form>
            {error && <p role="alert" className="mb-4 text-red-400">{error}</p>}
            <div className="bg-dark-2 rounded-2xl border border-white/5 overflow-hidden">
                <div className="lg:hidden divide-y divide-white/5">
                    {subscriptions.map((subscription) => {
                        const effectiveStatus = getSubscriptionStatus(subscription)
                        const isExpired = effectiveStatus === 'expired'

                        return (
                            <div key={subscription.id} className="p-4 space-y-4">
                                <div>
                                    <div className="font-semibold">{subscription.first_name} {subscription.last_name}</div>
                                    <div className="text-sm text-gray-400 break-all">{subscription.email}</div>
                                </div>
                                <div className="grid grid-cols-2 gap-3 text-sm">
                                    <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                                        <div className="text-gray-500 text-xs mb-1">Plan</div>
                                        <div>{paymentLabel(subscription)}</div>
                                    </div>
                                    <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                                        <div className="text-gray-500 text-xs mb-1">Durum</div>
                                        <span className={`text-xs font-bold px-3 py-1 rounded-full ${effectiveStatus === 'active'
                                            ? 'bg-emerald-500/20 text-emerald-400'
                                            : effectiveStatus === 'expired'
                                                ? 'bg-gray-500/20 text-gray-400'
                                                : 'bg-red-500/20 text-red-400'
                                            }`}>
                                            {statusLabel(effectiveStatus)}
                                        </span>
                                    </div>
                                    <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                                        <div className="text-gray-500 text-xs mb-1">Başlangıç</div>
                                        <div>{subscription.start_date ? new Date(subscription.start_date).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) : '—'}</div>
                                    </div>
                                    <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                                        <div className="text-gray-500 text-xs mb-1">BitiÅŸ</div>
                                        <div>{subscription.end_date ? new Date(subscription.end_date).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) : 'â€”'}</div>
                                    </div>
                                </div>
                                <div className="flex flex-wrap gap-3">
                                    {paymentActions(subscription)}
                                    {subscription.source === 'legacy' && effectiveStatus === 'active' && (
                                        <button onClick={() => updateSubscription(subscription.id, { status: 'cancelled' })} className="text-xs text-red-400 hover:text-red-300 transition-all">
                                            Ä°ptal Et
                                        </button>
                                    )}
                                    {subscription.source === 'legacy' && !isExpired && effectiveStatus !== 'active' && (
                                        <button onClick={() => continueSubscription(subscription.id)} className="text-xs text-emerald-400 hover:text-emerald-300 transition-all">
                                            Devam Ettir
                                        </button>
                                    )}
                                    {subscription.source === 'legacy' && isExpired && (
                                        <>
                                            <button onClick={() => continueSubscription(subscription.id)} className="text-xs text-emerald-400 hover:text-emerald-300 transition-all">
                                                Devam Ettir
                                            </button>
                                            <button onClick={() => deleteSubscription(subscription.id)} className="inline-flex items-center gap-1 text-xs text-red-400 hover:text-red-300 transition-all">
                                                <Trash2 size={14} /> Sil
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>
                        )
                    })}
                    {subscriptions.length === 0 && (
                        <div className="text-center py-12 text-gray-400">HenÃ¼z abonelik bulunmuyor.</div>
                    )}
                </div>

                <div className="hidden lg:block overflow-x-auto">
                <table className="w-full min-w-[900px]">
                    <thead>
                        <tr className="border-b border-white/5">
                            <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Kullanıcı</th>
                            <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Plan</th>
                            <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Durum</th>
                            <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Başlangıç</th>
                            <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Bitiş</th>
                            <th className="text-right text-xs font-bold text-gray-500 uppercase px-6 py-4">İşlem</th>
                        </tr>
                    </thead>
                    <tbody>
                        {subscriptions.map((subscription) => {
                            const effectiveStatus = getSubscriptionStatus(subscription)
                            const isExpired = effectiveStatus === 'expired'

                            return (
                                <tr key={subscription.id} className="border-b border-white/5 hover:bg-white/[.02]">
                                    <td className="px-6 py-4">
                                        <div className="font-semibold">{subscription.first_name} {subscription.last_name}</div>
                                        <div className="text-sm text-gray-400">{subscription.email}</div>
                                    </td>
                                    <td className="px-6 py-4 text-sm">{paymentLabel(subscription)}</td>
                                    <td className="px-6 py-4">
                                        <span className={`text-xs font-bold px-3 py-1 rounded-full ${effectiveStatus === 'active'
                                            ? 'bg-emerald-500/20 text-emerald-400'
                                            : effectiveStatus === 'expired'
                                                ? 'bg-gray-500/20 text-gray-400'
                                                : 'bg-red-500/20 text-red-400'
                                            }`}>
                                            {statusLabel(effectiveStatus)}
                                        </span>
                                    </td>
                                    <td className="px-6 py-4 text-sm text-gray-400">{subscription.start_date ? new Date(subscription.start_date).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) : '—'}</td>
                                    <td className="px-6 py-4 text-sm text-gray-400">{subscription.end_date ? new Date(subscription.end_date).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) : '—'}</td>
                                    <td className="px-6 py-4 text-right">
                                        {paymentActions(subscription)}
                                        {subscription.source === 'legacy' && effectiveStatus === 'active' && (
                                            <button onClick={() => updateSubscription(subscription.id, { status: 'cancelled' })} className="text-xs text-red-400 hover:text-red-300 transition-all">
                                                İptal Et
                                            </button>
                                        )}
                                        {subscription.source === 'legacy' && !isExpired && effectiveStatus !== 'active' && (
                                            <button onClick={() => continueSubscription(subscription.id)} className="text-xs text-emerald-400 hover:text-emerald-300 transition-all">
                                                Devam Ettir
                                            </button>
                                        )}
                                        {subscription.source === 'legacy' && isExpired && (
                                            <div className="inline-flex items-center gap-3">
                                                <button onClick={() => continueSubscription(subscription.id)} className="text-xs text-emerald-400 hover:text-emerald-300 transition-all">
                                                    Devam Ettir
                                                </button>
                                                <button onClick={() => deleteSubscription(subscription.id)} className="inline-flex items-center gap-1 text-xs text-red-400 hover:text-red-300 transition-all">
                                                    <Trash2 size={14} /> Sil
                                                </button>
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            )
                        })}
                        {subscriptions.length === 0 && (
                            <tr><td colSpan="6" className="text-center py-12 text-gray-400">Henüz abonelik bulunmuyor.</td></tr>
                        )}
                    </tbody>
                </table>
                </div>
            </div>
            {totalPages > 1 && (
                <div className="mt-4 flex items-center justify-end gap-4 text-sm">
                    <button disabled={page <= 1} onClick={() => setParams({ search, page: page - 1 })} className="disabled:opacity-40">Önceki</button>
                    <span>{page} / {totalPages}</span>
                    <button disabled={page >= totalPages} onClick={() => setParams({ search, page: page + 1 })} className="disabled:opacity-40">Sonraki</button>
                </div>
            )}

            {editPlan && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
                    <div className="bg-dark-2 rounded-2xl border border-white/10 p-5 sm:p-8 w-full max-w-md">
                        <div className="flex items-center justify-between mb-6">
                            <h2 className="text-xl font-bold">{editPlan === 'add' ? 'Yeni Plan' : 'Plan Düzenle'}</h2>
                            <button onClick={() => setEditPlan(null)} className="text-gray-400 hover:text-white"><X size={20} /></button>
                        </div>
                        <div className="space-y-4">
                            <input value={planForm.name || ''} onChange={(e) => setPlanForm((f) => ({ ...f, name: e.target.value }))} placeholder="Plan Adı" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                            <input value={planForm.monthly_price || ''} onChange={(e) => setPlanForm((f) => ({ ...f, monthly_price: e.target.value }))} placeholder="Aylık Fiyat (₺)" type="number" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                            <input value={planForm.daily_free_minutes || ''} onChange={(e) => setPlanForm((f) => ({ ...f, daily_free_minutes: parseInt(e.target.value, 10) || 0 }))} placeholder="Günlük Ücretsiz Dakika" type="number" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        </div>
                        <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 mt-8">
                            <button onClick={() => setEditPlan(null)} className="px-5 py-2.5 rounded-xl border border-white/10 text-gray-400 hover:text-white transition-all">İptal</button>
                            <button onClick={savePlan} className="px-5 py-2.5 rounded-xl bg-primary hover:bg-primary/80 text-white font-semibold transition-all">Kaydet</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
