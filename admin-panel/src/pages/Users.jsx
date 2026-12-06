import React, { useState, useEffect, useRef } from 'react'
import { Search, Edit, Ban, CheckCircle, X, UserPlus, Trash2, Key, RefreshCw } from 'lucide-react'
import api from '../api'
import { Link } from 'react-router-dom'

export default function UserManagement() {
    const [users, setUsers] = useState([])
    const [total, setTotal] = useState(0)
    const [page, setPage] = useState(1)
    const [loading, setLoading] = useState(true)
    const [search, setSearch] = useState('')
    const [appliedSearch, setAppliedSearch] = useState('')
    const requestId = useRef(0)
    const pageSize = 20
    const totalPages = Math.max(1, Math.ceil(total / pageSize))
    const [roleFilter, setRoleFilter] = useState('all')
    const [modal, setModal] = useState(null) // 'add' | 'edit' | 'reset'
    const [form, setForm] = useState({})
    const [universities, setUniversities] = useState([])
    const [departments, setDepartments] = useState([])
    const [resetSaved, setResetSaved] = useState(false)
    const [resetStatus, setResetStatus] = useState('')
    const [resetSending, setResetSending] = useState(false)

    useEffect(() => { loadUsers() }, [page, roleFilter, appliedSearch])
    useEffect(() => { loadUniversities() }, [])

    async function loadUsers() {
        const currentRequest = ++requestId.current
        setLoading(true)
        try {
            const { data } = await api.get('/users', { params: { page, limit: pageSize, search: appliedSearch, filter: roleFilter } })
            if (currentRequest !== requestId.current) return
            setUsers(data.data || [])
            setTotal(data.total || 0)
            const lastPage = Math.max(1, Math.ceil((data.total || 0) / pageSize))
            if (page > lastPage) setPage(lastPage)
        } catch (err) {
            console.error(err)
        } finally {
            if (currentRequest === requestId.current) setLoading(false)
        }
    }

    async function loadUniversities() {
        try {
            const { data } = await api.get('/universities')
            setUniversities(data)
        } catch (err) { console.error(err) }
    }

    async function loadDepartments(uniId) {
        if (!uniId) { setDepartments([]); return }
        try {
            const { data } = await api.get('/departments', { params: { university_id: uniId } })
            setDepartments(data)
        } catch (err) { console.error(err) }
    }

    function openAdd() {
        setForm({ email: '', password: '', first_name: '', last_name: '', role: 'user', plan: 'free', university_id: '', department_id: '' })
        setResetSaved(false)
        setResetStatus('')
        setDepartments([])
        setModal('add')
    }

    function openEdit(u) {
        const normalizedPlan = String(u.plan || '').toLowerCase().startsWith('premium') ? 'premium' : 'free'
        setForm({ ...u, role: u.role || 'user', plan: normalizedPlan, originalPlan: normalizedPlan, university_id: u.university_id || '', department_id: u.department_id || '' })
        if (u.university_id) loadDepartments(u.university_id)
        setModal('edit')
    }

    function openReset(u) {
        setForm(u)
        setResetSaved(false)
        setResetStatus('')
        setModal('reset')
    }

    async function saveUser() {
        try {
            let response
            if (modal === 'add') {
                response = await api.post('/users', form)
            } else if (modal === 'edit') {
                response = await api.put(`/users/${form.id}`, { ...form, plan: form.payment_managed || form.plan === form.originalPlan ? undefined : form.plan })
            }

            const requestedPlan = String(form.plan || 'free').toLowerCase()
            const effectivePlan = String(response?.data?.effective_plan || requestedPlan).toLowerCase()
            if (!form.payment_managed && effectivePlan !== requestedPlan) {
                alert(`Plan güncellenemedi. Beklenen: ${requestedPlan}, oluşan: ${effectivePlan}`)
            }
            setModal(null)
            loadUsers()
        } catch (err) {
            alert(err.response?.data?.error || 'Hata oluştu')
        }
    }

    async function resetPassword() {
        if (resetSending || resetSaved) return
        setResetSending(true)
        setResetStatus('')
        try {
            const { data } = await api.put(`/users/${form.id}/reset-password`)
            if (!data?.emailed) {
                throw new Error('Yeni sifre e-postasi gonderilemedi.')
            }
            setResetSaved(true)
        } catch (err) {
            setResetSaved(false)
            setResetStatus(err.response?.data?.error || 'Yeni şifre e-postası gönderilemedi.')
        } finally {
            setResetSending(false)
        }
    }

    async function toggleStatus(id) {
        try {
            await api.put(`/users/${id}/toggle-status`)
            loadUsers()
        } catch (err) { console.error(err) }
    }

    async function deleteUser(id) {
        if (!confirm('Bu kullanıcıyı silmek istediğinize emin misiniz?')) return
        try {
            await api.delete(`/users/${id}`)
            loadUsers()
        } catch (err) { console.error(err) }
    }

    function handleUniChange(uniId) {
        setForm(f => ({ ...f, university_id: uniId, department_id: '' }))
        loadDepartments(uniId)
    }

    function isPremiumPlan(plan) {
        return String(plan || '').toLowerCase().startsWith('premium')
    }

    function applySearch() {
        setPage(1)
        if (appliedSearch === search.trim() && page === 1) loadUsers()
        else setAppliedSearch(search.trim())
    }
    function changeFilter(filter) {
        setPage(1)
        setRoleFilter(filter)
    }
    return (
        <div>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
                <div>
                    <h1 className="text-2xl font-bold">Kullanıcı Yönetimi</h1>
                    <p className="text-gray-400 mt-1">{total} kullanıcı</p>
                </div>
                <button onClick={openAdd} className="flex items-center justify-center gap-2 bg-primary hover:bg-primary/80 text-white font-semibold px-5 py-2.5 rounded-xl transition-all w-full sm:w-auto">
                    <UserPlus size={18} /> Yeni Kullanıcı Ekle
                </button>
            </div>

            <div className="mb-6 flex flex-col sm:flex-row gap-4">
                <div className="relative flex-1">
                    <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input
                        value={search} onChange={e => setSearch(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && applySearch()}
                        placeholder="İsim veya e-posta ile ara..."
                        className="w-full pl-11 pr-4 py-3 bg-dark-2 border border-white/10 rounded-xl text-white placeholder:text-gray-500 focus:border-primary focus:outline-none"
                    />
                </div>
                <button onClick={applySearch} className="bg-dark-2 border border-white/10 px-4 py-3 rounded-xl text-gray-400 hover:text-white transition-all w-full sm:w-auto flex items-center justify-center">
                    <RefreshCw size={18} />
                </button>
            </div>

            <div className="mb-6 flex flex-wrap gap-3">
                <button onClick={() => changeFilter('all')} className={`px-4 py-2 rounded-xl border text-sm font-semibold transition-all ${roleFilter === 'all' ? 'bg-primary/20 text-primary border-primary/30' : 'bg-dark-2 border-white/10 text-gray-400 hover:text-white'}`}>
                    Tüm Kullanıcılar
                </button>
                <button onClick={() => changeFilter('user')} className={`px-4 py-2 rounded-xl border text-sm font-semibold transition-all ${roleFilter === 'user' ? 'bg-primary/20 text-primary border-primary/30' : 'bg-dark-2 border-white/10 text-gray-400 hover:text-white'}`}>
                    Free Kullanıcılar
                </button>
                <button onClick={() => changeFilter('admin')} className={`px-4 py-2 rounded-xl border text-sm font-semibold transition-all ${roleFilter === 'admin' ? 'bg-primary/20 text-primary border-primary/30' : 'bg-dark-2 border-white/10 text-gray-400 hover:text-white'}`}>
                    Admin Kullanıcılar
                </button>
                <button onClick={() => changeFilter('premium')} className={`px-4 py-2 rounded-xl border text-sm font-semibold transition-all ${roleFilter === 'premium' ? 'bg-primary/20 text-primary border-primary/30' : 'bg-dark-2 border-white/10 text-gray-400 hover:text-white'}`}>
                    Premium Üyeler
                </button>
            </div>

            <div className="bg-dark-2 rounded-2xl border border-white/5 overflow-hidden">
                {loading ? (
                    <div className="flex items-center justify-center py-20">
                        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                    </div>
                ) : (
                    <>
                        <div className="lg:hidden divide-y divide-white/5">
                            {users.map((u) => {
                                const isPremium = isPremiumPlan(u.plan)
                                return (
                                    <div key={u.id} className="p-4 space-y-4">
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0">
                                                <div className="font-semibold">{u.first_name} {u.last_name}</div>
                                                <div className="text-sm text-gray-400 break-all">{u.email}</div>
                                            </div>
                                            <span className={`text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${u.role === 'admin' ? 'bg-amber-500/20 text-amber-300' : 'bg-white/5 text-gray-400'}`}>
                                                {u.role === 'admin' ? 'Admin' : 'Kullanıcı'}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-2 gap-3 text-sm">
                                            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                                                <div className="text-gray-500 text-xs mb-1">Üniversite / Bölüm</div>
                                                <div>{u.university_name || '—'}</div>
                                                <div className="text-gray-400 mt-1">{u.department_name || '—'}</div>
                                            </div>
                                            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-3">
                                                <div className="text-gray-500 text-xs mb-1">Plan / Durum</div>
                                                <div>
                                                    <span className={`text-xs font-bold px-3 py-1 rounded-full ${isPremium ? 'bg-primary/20 text-primary' : 'bg-white/5 text-gray-400'}`}>
                                                        {isPremium ? 'Premium' : 'Free'}
                                                    </span>
                                                </div>
                                                <div className="mt-2">
                                                    <span className={`text-xs font-bold px-3 py-1 rounded-full ${u.is_active ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'}`}>
                                                        {u.is_active ? 'Aktif' : 'Askıda'}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="text-xs text-gray-500">Kayıt: {new Date(u.created_at).toLocaleDateString('tr-TR')}</div>
                                        <div className="grid grid-cols-4 gap-2">
                                            <button onClick={() => openEdit(u)} className="p-3 rounded-xl bg-white/5 text-gray-300 hover:text-primary transition-all flex items-center justify-center" title="Düzenle"><Edit size={16} /></button>
                                            <button onClick={() => openReset(u)} className="p-3 rounded-xl bg-white/5 text-gray-300 hover:text-amber-400 transition-all flex items-center justify-center" title="Şifre Sıfırla"><Key size={16} /></button>
                                            <button onClick={() => toggleStatus(u.id)} className="p-3 rounded-xl bg-white/5 text-gray-300 hover:text-orange-400 transition-all flex items-center justify-center" title={u.is_active ? 'Askıya Al' : 'Aktif Et'}>{u.is_active ? <Ban size={16} /> : <CheckCircle size={16} />}</button>
                                            <button onClick={() => deleteUser(u.id)} className="p-3 rounded-xl bg-white/5 text-gray-300 hover:text-red-400 transition-all flex items-center justify-center" title="Sil"><Trash2 size={16} /></button>
                                        </div>
                                    </div>
                                )
                            })}
                            {users.length === 0 ? <div className="text-center py-12 text-gray-400">Kullanıcı bulunamadı.</div> : null}
                        </div>

                        <div className="hidden lg:block overflow-x-auto">
                            <table className="w-full min-w-[920px]">
                                <thead>
                                    <tr className="border-b border-white/5">
                                        <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Kullanıcı</th>
                                        <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Üniversite / Bölüm</th>
                                        <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Plan</th>
                                        <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Durum</th>
                                        <th className="text-left text-xs font-bold text-gray-500 uppercase px-6 py-4">Kayıt</th>
                                        <th className="text-right text-xs font-bold text-gray-500 uppercase px-6 py-4">İşlem</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {users.map(u => (
                                        (() => {
                                            const isPremium = isPremiumPlan(u.plan)
                                            return (
                                                <tr key={u.id} className="border-b border-white/5 hover:bg-white/[.02] transition-all">
                                                    <td className="px-6 py-4">
                                                        <div className="font-semibold">{u.first_name} {u.last_name}</div>
                                                        <div className="mt-1">
                                                            <span className={`text-[11px] font-bold px-2.5 py-1 rounded-full ${u.role === 'admin' ? 'bg-amber-500/20 text-amber-300' : 'bg-white/5 text-gray-400'}`}>
                                                                {u.role === 'admin' ? 'Admin' : 'Kullanıcı'}
                                                            </span>
                                                        </div>
                                                        <div className="text-sm text-gray-400">{u.email}</div>
                                                    </td>
                                                    <td className="px-6 py-4 text-sm text-gray-300">
                                                        {u.university_name || '—'}
                                                        {u.department_name && <><br /><span className="text-gray-400">{u.department_name}</span></>}
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <span className={`text-xs font-bold px-3 py-1 rounded-full ${isPremium ? 'bg-primary/20 text-primary' : 'bg-white/5 text-gray-400'}`}>
                                                            {isPremium ? 'Premium' : 'Free'}
                                                        </span>
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <span className={`text-xs font-bold px-3 py-1 rounded-full ${u.is_active ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'}`}>
                                                            {u.is_active ? 'Aktif' : 'Askıda'}
                                                        </span>
                                                    </td>
                                                    <td className="px-6 py-4 text-sm text-gray-400">
                                                        {new Date(u.created_at).toLocaleDateString('tr-TR')}
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <div className="flex items-center justify-end gap-2">
                                                            <button onClick={() => openEdit(u)} className="p-2 rounded-lg hover:bg-white/5 text-gray-400 hover:text-primary transition-all" title="Düzenle"><Edit size={16} /></button>
                                                            <button onClick={() => openReset(u)} className="p-2 rounded-lg hover:bg-white/5 text-gray-400 hover:text-amber-400 transition-all" title="Şifre Sıfırla"><Key size={16} /></button>
                                                            <button onClick={() => toggleStatus(u.id)} className="p-2 rounded-lg hover:bg-white/5 text-gray-400 hover:text-orange-400 transition-all" title={u.is_active ? 'Askıya Al' : 'Aktif Et'}>{u.is_active ? <Ban size={16} /> : <CheckCircle size={16} />}</button>
                                                            <button onClick={() => deleteUser(u.id)} className="p-2 rounded-lg hover:bg-white/5 text-gray-400 hover:text-red-400 transition-all" title="Sil"><Trash2 size={16} /></button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            )
                                        })()
                                    ))}
                                    {users.length === 0 && (
                                        <tr><td colSpan="6" className="text-center py-12 text-gray-400">Kullanıcı bulunamadı.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </div>

            <nav aria-label="Kullanıcı sayfaları" className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-gray-400">{total ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, total)} / {total} kullanıcı</p>
                <div className="flex flex-wrap items-center gap-3">
                    <button disabled={loading || page <= 1} onClick={() => setPage(p => p - 1)} className="px-4 py-2 rounded-xl border border-white/10 disabled:opacity-40">Önceki</button>
                    <label className="text-sm flex items-center gap-2">Sayfa <input aria-label="Sayfa numarası" type="number" min="1" max={totalPages} value={page} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= totalPages) setPage(n) }} className="w-16 px-2 py-2 rounded-lg bg-dark border border-white/10" /> / {totalPages}</label>
                    <button disabled={loading || page >= totalPages} onClick={() => setPage(p => p + 1)} className="px-4 py-2 rounded-xl border border-white/10 disabled:opacity-40">Sonraki</button>
                </div>
            </nav>
            {(modal === 'add' || modal === 'edit') && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
                    <div className="bg-dark-2 rounded-2xl border border-white/10 p-5 sm:p-8 w-full max-w-lg max-h-[90vh] overflow-y-auto">
                        <div className="flex items-center justify-between mb-6">
                            <h2 className="text-xl font-bold">{modal === 'add' ? 'Yeni Kullanıcı Ekle' : 'Kullanıcı Düzenle'}</h2>
                            <button onClick={() => setModal(null)} className="text-gray-400 hover:text-white"><X size={20} /></button>
                        </div>
                        <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <input value={form.first_name || ''} onChange={e => setForm(f => ({ ...f, first_name: e.target.value }))} placeholder="Ad" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                                <input value={form.last_name || ''} onChange={e => setForm(f => ({ ...f, last_name: e.target.value }))} placeholder="Soyad" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                            </div>
                            <input value={form.email || ''} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder="E-posta" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                            {modal === 'add' && (
                                <input value={form.password || ''} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} placeholder="Şifre (min 6 karakter)" type="password" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                            )}
                            <select value={form.role || 'user'} onChange={e => setForm(f => ({ ...f, role: e.target.value }))} className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none">
                                <option value="user">Kullanıcı</option>
                                <option value="admin">Admin</option>
                            </select>
                            <label htmlFor="user-membership-type" className="block text-sm font-semibold">Üyelik tipi</label>
                            <select id="user-membership-type" disabled={form.payment_managed} value={form.plan || 'free'} onChange={e => setForm(f => ({ ...f, plan: e.target.value }))} className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none">
                                <option value="free">Ücretsiz</option>
                                <option value="premium">{form.payment_managed ? 'Premium' : 'Admin tarafından Premium'}</option>
                            </select>
                            {!form.payment_managed && form.plan === 'premium' && form.originalPlan !== 'premium' && (
                                <p className="text-sm text-gray-400">Premium erişimi bir ay sürer. Otomatik yenileme ve ödeme yapılmaz.</p>
                            )}
                            {form.payment_managed && <Link to={`/subscriptions?search=${encodeURIComponent(form.email)}`} className="block text-sm text-primary">iyzico aboneliğini görüntüle</Link>}
                            <select value={form.university_id || ''} onChange={e => handleUniChange(e.target.value)} className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none">
                                <option value="">Üniversite Seçin</option>
                                {universities.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </select>
                            <select value={form.department_id || ''} onChange={e => setForm(f => ({ ...f, department_id: e.target.value }))} className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" disabled={!departments.length}>
                                <option value="">Bölüm Seçin</option>
                                {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                            </select>
                        </div>
                        <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 mt-8">
                            <button onClick={() => setModal(null)} className="px-5 py-2.5 rounded-xl border border-white/10 text-gray-400 hover:text-white transition-all">İptal</button>
                            <button onClick={saveUser} className="px-5 py-2.5 rounded-xl bg-primary hover:bg-primary/80 text-white font-semibold transition-all">Kaydet</button>
                        </div>
                    </div>
                </div>
            )}

            {modal === 'reset' && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
                    <div className="bg-dark-2 rounded-2xl border border-white/10 p-5 sm:p-8 w-full max-w-md">
                        <div className="flex items-center justify-between mb-6">
                            <h2 className="text-xl font-bold">Şifre Sıfırla</h2>
                            <button onClick={() => setModal(null)} className="text-gray-400 hover:text-white"><X size={20} /></button>
                        </div>
                        <p className="text-gray-400 mb-4">{form.first_name} {form.last_name} ({form.email})</p>
                        <div className="rounded-xl border border-white/10 bg-dark px-4 py-4 text-sm text-gray-300 leading-6">
                            Bu işlem kullanıcı için yeni bir geçici şifre üretir ve doğrudan <strong>{form.email}</strong> adresine gönderir.
                            Panel içinde parola gösterilmez.
                        </div>
                        {resetSaved && <div role="status" className="text-emerald-400 text-sm mt-2">Yeni şifre e-posta adresine gönderildi.</div>}
                        {resetStatus && <div role="alert" className="text-red-400 text-sm mt-2">{resetStatus}</div>}
                        <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 mt-8">
                            <button onClick={() => setModal(null)} className="px-5 py-2.5 rounded-xl border border-white/10 text-gray-400 hover:text-white transition-all">İptal</button>
                            <button onClick={resetPassword} disabled={resetSending || resetSaved} className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-500/80 text-white font-semibold transition-all disabled:opacity-60">{resetSaved ? 'E-posta Gönderildi' : resetSending ? 'Gönderiliyor…' : 'Yeni Şifreyi E-postaya Gönder'}</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
