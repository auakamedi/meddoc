import React, { useEffect, useState } from 'react'
import {
    Save,
    Globe,
    Shield,
    ToggleLeft,
    ToggleRight,
    User,
    Image as ImageIcon,
    Link as LinkIcon,
    Upload,
    Database,
    RefreshCw
} from 'lucide-react'
import api from '../api'

function Toggle({ value, onChange }) {
    const isOn = value === 'true' || value === true
    return (
        <button type="button" onClick={() => onChange(String(!isOn))}>
            {isOn ? <ToggleRight size={28} className="text-primary" /> : <ToggleLeft size={28} className="text-gray-500" />}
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

export default function Settings() {
    const [settings, setSettings] = useState({
        monthly_price: '49.99',
        trial_seconds: '600',
        site_name: 'Açık ve Uzaktan Akademi',
        maintenance_mode: 'false',
        registration_enabled: 'true',
        max_daily_questions: '100'
    })
    const [profile, setProfile] = useState({
        email: '',
        first_name: '',
        last_name: '',
        current_password: '',
        new_password: ''
    })
    const [branding, setBranding] = useState({
        site_logo_url: '',
        site_favicon_url: ''
    })
    const [backups, setBackups] = useState([])
    const [backupMeta, setBackupMeta] = useState({ retention_count: 3, schedule: 'Her gün 00:00' })
    const [restoreModal, setRestoreModal] = useState({ open: false, backupId: '', email: '', password: '' })
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [saved, setSaved] = useState('')

    useEffect(() => {
        loadAll()
    }, [])

    async function loadAll() {
        try {
            const [settingsRes, profileRes, brandingRes, backupsRes] = await Promise.all([
                api.get('/settings'),
                api.get('/profile'),
                api.get('/branding'),
                api.get('/backups')
            ])

            setSettings((prev) => ({ ...prev, ...settingsRes.data }))
            setProfile((prev) => ({
                ...prev,
                email: profileRes.data?.email || '',
                first_name: profileRes.data?.first_name || '',
                last_name: profileRes.data?.last_name || '',
                current_password: '',
                new_password: ''
            }))
            setBranding((prev) => ({ ...prev, ...brandingRes.data }))
            setBackups(backupsRes.data?.backups || [])
            setBackupMeta({
                retention_count: backupsRes.data?.retention_count ?? 3,
                schedule: backupsRes.data?.schedule || 'Her gün 00:00'
            })
        } catch (err) {
            console.error(err)
        } finally {
            setLoading(false)
        }
    }

    async function handleSaveSettings() {
        setSaving(true)
        try {
            await api.put('/settings', settings)
            setSaved('Genel ayarlar kaydedildi.')
            setTimeout(() => setSaved(''), 3000)
        } catch (err) {
            alert(err.response?.data?.error || 'Ayarlar kaydedilemedi')
        } finally {
            setSaving(false)
        }
    }

    async function handleSaveProfile() {
        setSaving(true)
        try {
            const payload = {
                email: profile.email,
                first_name: profile.first_name,
                last_name: profile.last_name
            }
            if (profile.new_password) {
                payload.current_password = profile.current_password
                payload.new_password = profile.new_password
            }
            const { data } = await api.put('/profile', payload)
            if (data?.user) {
                localStorage.setItem('admin_user', JSON.stringify(data.user))
            }
            setProfile((prev) => ({ ...prev, current_password: '', new_password: '' }))
            setSaved('Admin profili güncellendi.')
            setTimeout(() => setSaved(''), 3000)
        } catch (err) {
            alert(err.response?.data?.error || 'Profil güncellenemedi')
        } finally {
            setSaving(false)
        }
    }

    async function handleSaveBrandingLinks() {
        setSaving(true)
        try {
            await api.put('/branding', branding)
            await api.put('/settings', branding)
            setSaved('Logo ve ikon linkleri güncellendi.')
            setTimeout(() => setSaved(''), 3000)
        } catch (err) {
            alert(err.response?.data?.error || 'Marka ayarları kaydedilemedi')
        } finally {
            setSaving(false)
        }
    }

    function fileToDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result)
            reader.onerror = reject
            reader.readAsDataURL(file)
        })
    }

    async function uploadBrandFile(type, file) {
        if (!file) return
        setSaving(true)
        try {
            const fileData = await fileToDataUrl(file)
            const { data } = await api.post('/branding/upload', {
                type,
                file_name: file.name,
                file_data: fileData
            })
            const key = type === 'logo' ? 'site_logo_url' : 'site_favicon_url'
            const nextBranding = { ...branding, [key]: data.url || '' }
            setBranding(nextBranding)
            await api.put('/settings', nextBranding)
            setSaved(`${type === 'logo' ? 'Logo' : 'İkon'} yüklendi.`)
            setTimeout(() => setSaved(''), 3000)
        } catch (err) {
            alert(err.response?.data?.error || 'Dosya yüklenemedi')
        } finally {
            setSaving(false)
        }
    }

    async function handleCreateBackup() {
        setSaving(true)
        try {
            await api.post('/backups/create')
            await loadAll()
            setSaved('Yeni yedek oluşturuldu.')
            setTimeout(() => setSaved(''), 3000)
        } catch (err) {
            alert(err.response?.data?.error || 'Yedek oluşturulamadı')
        } finally {
            setSaving(false)
        }
    }

    async function handleRestoreBackup() {
        if (!restoreModal.backupId || !restoreModal.email || !restoreModal.password) return
        setSaving(true)
        try {
            await api.post('/backups/restore', {
                backup_id: restoreModal.backupId,
                email: restoreModal.email,
                password: restoreModal.password
            })
            setRestoreModal({ open: false, backupId: '', email: '', password: '' })
            await loadAll()
            setSaved('Yedek geri yüklendi.')
            setTimeout(() => setSaved(''), 3000)
        } catch (err) {
            alert(err.response?.data?.error || 'Yedek geri yüklenemedi')
        } finally {
            setSaving(false)
        }
    }

    if (loading) {
        return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
    }

    return (
        <div>
            <div className="flex items-center justify-between mb-8">
                <div>
                    <h1 className="text-2xl font-bold">Ayarlar</h1>
                    <p className="text-gray-400 mt-1">Profil, güvenlik, site ayarları, marka yönetimi ve yedekleme</p>
                </div>
                <button onClick={handleSaveSettings} disabled={saving} className="flex items-center gap-2 bg-primary hover:bg-primary/80 disabled:opacity-50 text-white font-semibold px-5 py-2.5 rounded-xl transition-all">
                    <Save size={18} /> {saving ? 'Kaydediliyor...' : 'Genel Ayarları Kaydet'}
                </button>
            </div>

            {saved && <div className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-4 py-3 rounded-xl mb-6 text-sm">✓ {saved}</div>}

            <div className="space-y-6">
                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6">
                    <div className="flex items-center gap-3 mb-6">
                        <User size={20} className="text-cyan-400" />
                        <h2 className="font-bold text-lg">Admin Profili ve Şifre</h2>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <input value={profile.first_name} onChange={e => setProfile(s => ({ ...s, first_name: e.target.value }))} placeholder="Ad" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        <input value={profile.last_name} onChange={e => setProfile(s => ({ ...s, last_name: e.target.value }))} placeholder="Soyad" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        <input value={profile.email} onChange={e => setProfile(s => ({ ...s, email: e.target.value }))} placeholder="E-posta" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none md:col-span-2" />
                        <input value={profile.current_password} onChange={e => setProfile(s => ({ ...s, current_password: e.target.value }))} placeholder="Mevcut şifre (şifre değişimi için)" type="password" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        <input value={profile.new_password} onChange={e => setProfile(s => ({ ...s, new_password: e.target.value }))} placeholder="Yeni şifre (opsiyonel)" type="password" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                    </div>
                    <div className="mt-4">
                        <button onClick={handleSaveProfile} className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-semibold transition-all">
                            Profili Güncelle
                        </button>
                    </div>
                </div>

                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6">
                    <div className="flex items-center gap-3 mb-6">
                        <ImageIcon size={20} className="text-amber-400" />
                        <h2 className="font-bold text-lg">Site Logo ve İkon</h2>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div>
                            <label className="text-sm font-semibold text-gray-400 mb-2 block">Logo Linki</label>
                            <div className="flex gap-2">
                                <input value={branding.site_logo_url || ''} onChange={e => setBranding(s => ({ ...s, site_logo_url: e.target.value }))} placeholder="https://.../logo.png" className="flex-1 bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                                <button onClick={handleSaveBrandingLinks} className="px-3 rounded-xl border border-white/10 text-gray-300 hover:text-white"><LinkIcon size={16} /></button>
                            </div>
                            <label className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/10 cursor-pointer hover:border-primary/50">
                                <Upload size={16} />
                                <span className="text-sm">Dosya Yükle</span>
                                <input type="file" className="hidden" onChange={e => uploadBrandFile('logo', e.target.files?.[0])} />
                            </label>
                            {branding.site_logo_url && <img src={branding.site_logo_url} alt="logo" className="mt-3 h-14 object-contain rounded bg-dark p-2 border border-white/10" />}
                        </div>
                        <div>
                            <label className="text-sm font-semibold text-gray-400 mb-2 block">Favicon Linki</label>
                            <div className="flex gap-2">
                                <input value={branding.site_favicon_url || ''} onChange={e => setBranding(s => ({ ...s, site_favicon_url: e.target.value }))} placeholder="https://.../favicon.ico" className="flex-1 bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                                <button onClick={handleSaveBrandingLinks} className="px-3 rounded-xl border border-white/10 text-gray-300 hover:text-white"><LinkIcon size={16} /></button>
                            </div>
                            <label className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/10 cursor-pointer hover:border-primary/50">
                                <Upload size={16} />
                                <span className="text-sm">Dosya Yükle</span>
                                <input type="file" className="hidden" onChange={e => uploadBrandFile('favicon', e.target.files?.[0])} />
                            </label>
                            {branding.site_favicon_url && <img src={branding.site_favicon_url} alt="favicon" className="mt-3 h-10 w-10 object-contain rounded bg-dark p-2 border border-white/10" />}
                        </div>
                    </div>
                </div>

                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6">
                    <div className="flex items-center gap-3 mb-6">
                        <Globe size={20} className="text-primary" />
                        <h2 className="font-bold text-lg">Genel Ayarlar</h2>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div>
                            <label className="text-sm font-semibold text-gray-400 mb-2 block">Site Adı</label>
                            <input value={settings.site_name || ''} onChange={e => setSettings(s => ({ ...s, site_name: e.target.value }))} className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        </div>
                        <div>
                            <label className="text-sm font-semibold text-gray-400 mb-2 block">Aylık Abonelik Fiyatı (₺)</label>
                            <input value={settings.monthly_price || ''} onChange={e => setSettings(s => ({ ...s, monthly_price: e.target.value }))} type="number" step="0.01" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        </div>
                        <div>
                            <label className="text-sm font-semibold text-gray-400 mb-2 block">Günlük Ücretsiz Süre (saniye)</label>
                            <input value={settings.trial_seconds || ''} onChange={e => setSettings(s => ({ ...s, trial_seconds: e.target.value }))} type="number" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                            <p className="text-xs text-gray-500 mt-1">{Math.round((settings.trial_seconds || 0) / 60)} dakika</p>
                        </div>
                        <div>
                            <label className="text-sm font-semibold text-gray-400 mb-2 block">Günlük Maks. Soru</label>
                            <input value={settings.max_daily_questions || ''} onChange={e => setSettings(s => ({ ...s, max_daily_questions: e.target.value }))} type="number" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                        </div>
                    </div>
                </div>

                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6">
                    <div className="flex items-center gap-3 mb-6">
                        <Shield size={20} className="text-amber-400" />
                        <h2 className="font-bold text-lg">Güvenlik ve Kontrol</h2>
                    </div>
                    <div className="space-y-4">
                        <div className="flex items-center justify-between p-4 bg-dark rounded-xl border border-white/5">
                            <div>
                                <div className="font-semibold">Bakım Modu</div>
                                <div className="text-sm text-gray-400">Site geçici olarak kapatılır</div>
                            </div>
                            <Toggle value={settings.maintenance_mode} onChange={v => setSettings(s => ({ ...s, maintenance_mode: v }))} />
                        </div>
                        <div className="flex items-center justify-between p-4 bg-dark rounded-xl border border-white/5">
                            <div>
                                <div className="font-semibold">Yeni Kayıt</div>
                                <div className="text-sm text-gray-400">Yeni kullanıcı kayıt olabilir</div>
                            </div>
                            <Toggle value={settings.registration_enabled} onChange={v => setSettings(s => ({ ...s, registration_enabled: v }))} />
                        </div>
                    </div>
                </div>

                <div className="bg-dark-2 rounded-2xl border border-white/5 p-6">
                    <div className="flex items-center justify-between gap-4 mb-6">
                        <div className="flex items-center gap-3">
                            <Database size={20} className="text-emerald-400" />
                            <div>
                                <h2 className="font-bold text-lg">Yedekleme ve Geri Yükleme</h2>
                                <p className="text-sm text-gray-400 mt-1">
                                    Sistem her gün gece 00:00'da otomatik yedek alır ve yalnızca son {backupMeta.retention_count} günlük yedekleri saklar.
                                </p>
                            </div>
                        </div>
                        <div className="flex gap-3">
                            <button onClick={loadAll} className="px-4 py-2 rounded-xl border border-white/10 text-gray-300 hover:text-white inline-flex items-center gap-2">
                                <RefreshCw size={16} /> Yenile
                            </button>
                            <button onClick={handleCreateBackup} disabled={saving} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-2 disabled:opacity-50">
                                <Database size={16} /> Şimdi Yedek Al
                            </button>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                        <div className="rounded-xl border border-white/5 bg-dark px-4 py-4">
                            <div className="text-sm text-gray-400">Otomatik Yedekleme</div>
                            <div className="text-lg font-semibold mt-1">{backupMeta.schedule}</div>
                        </div>
                        <div className="rounded-xl border border-white/5 bg-dark px-4 py-4">
                            <div className="text-sm text-gray-400">Saklama Politikası</div>
                            <div className="text-lg font-semibold mt-1">Son {backupMeta.retention_count} günlük yedek</div>
                        </div>
                    </div>

                    <div className="space-y-3">
                        {backups.length ? backups.map((backup) => (
                            <div key={backup.id} className="rounded-xl border border-white/5 bg-dark px-4 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                                <div>
                                    <div className="font-semibold">{backup.id}</div>
                                    <div className="text-sm text-gray-400 mt-1">
                                        {formatDateTime(backup.created_at)} • {backup.trigger === 'scheduled' ? 'Otomatik' : 'Manuel'}
                                    </div>
                                    <div className="text-xs text-gray-500 mt-2">
                                        Üni: {backup.table_counts?.universities ?? 0} • Bölüm: {backup.table_counts?.departments ?? 0} • Ders: {backup.table_counts?.courses ?? 0} • Sınav: {backup.table_counts?.exams ?? 0} • Soru: {backup.table_counts?.questions ?? 0}
                                    </div>
                                </div>
                                <button
                                    onClick={() => setRestoreModal({ open: true, backupId: backup.id, email: profile.email || '', password: '' })}
                                    disabled={saving}
                                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold disabled:opacity-50"
                                >
                                    Geri Yükle
                                </button>
                            </div>
                        )) : (
                            <div className="rounded-xl border border-white/5 bg-dark px-4 py-4 text-sm text-gray-400">
                                Henüz kayıtlı yedek yok.
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {restoreModal.open ? (
                <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="w-full max-w-md rounded-2xl border border-amber-500/20 bg-dark-2 p-6 space-y-5">
                        <div>
                            <h2 className="text-lg font-semibold">Yedek Geri Yükleme</h2>
                            <p className="text-sm text-gray-400 mt-1">
                                <strong>{restoreModal.backupId}</strong> yedeği geri yüklenecek. İşlemden önce admin giriş bilgileriniz doğrulanacaktır.
                            </p>
                        </div>

                        <label className="block space-y-2">
                            <span className="text-sm text-gray-300">Admin E-posta</span>
                            <input
                                value={restoreModal.email}
                                onChange={e => setRestoreModal(s => ({ ...s, email: e.target.value }))}
                                type="email"
                                className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none"
                            />
                        </label>

                        <label className="block space-y-2">
                            <span className="text-sm text-gray-300">Şifre</span>
                            <input
                                value={restoreModal.password}
                                onChange={e => setRestoreModal(s => ({ ...s, password: e.target.value }))}
                                type="password"
                                className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none"
                            />
                        </label>

                        <div className="flex justify-end gap-3">
                            <button
                                onClick={() => setRestoreModal({ open: false, backupId: '', email: '', password: '' })}
                                className="px-4 py-2 rounded-xl border border-white/10 text-gray-300 hover:text-white"
                            >
                                Vazgeç
                            </button>
                            <button
                                onClick={handleRestoreBackup}
                                disabled={saving || !restoreModal.email.trim() || !restoreModal.password}
                                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold disabled:opacity-50"
                            >
                                Doğrula ve Geri Yükle
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    )
}
