import React, { useEffect, useState } from 'react'
import { Save, Globe, Shield, ToggleLeft, ToggleRight, User, Image as ImageIcon, Link as LinkIcon, Upload, Database, RefreshCw } from 'lucide-react'
import api, { getToken } from '../api'

function Toggle({ value, onChange }) {
  const isOn = value === 'true' || value === true
  return <button type="button" onClick={() => onChange(String(!isOn))}>{isOn ? <ToggleRight size={28} className="text-primary" /> : <ToggleLeft size={28} className="text-gray-500" />}</button>
}

function formatDateTime(value) {
  if (!value) return '-'
  try { return new Date(value).toLocaleString('tr-TR') } catch { return value }
}

export default function Settings() {
  const [settings, setSettings] = useState({ monthly_price: '49.99', trial_seconds: '600', site_name: 'Acik ve Uzaktan Akademi', maintenance_mode: 'false', registration_enabled: 'true', max_daily_questions: '100' })
  const [profile, setProfile] = useState({ email: '', first_name: '', last_name: '', current_password: '', new_password: '' })
  const [branding, setBranding] = useState({ site_logo_url: '', site_favicon_url: '' })
  const [backups, setBackups] = useState([])
  const [backupMeta, setBackupMeta] = useState({ retention_count: 3, schedule: 'Sadece manuel', storage: 'Sunucu dosya sistemi' })
  const [restoreModal, setRestoreModal] = useState({ open: false, backupId: '', email: '', password: '' })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState('')

  useEffect(() => { loadAll() }, [])

  function flashSaved(message) {
    setSaved(message)
    window.setTimeout(() => setSaved(''), 3000)
  }

  async function loadAll() {
    try {
      const [settingsRes, profileRes, brandingRes, backupsRes] = await Promise.all([
        api.get('/settings'),
        api.get('/profile'),
        api.get('/branding'),
        api.get('/backups')
      ])
      setSettings((prev) => ({ ...prev, ...settingsRes.data }))
      setProfile((prev) => ({ ...prev, email: profileRes.data?.email || '', first_name: profileRes.data?.first_name || '', last_name: profileRes.data?.last_name || '', current_password: '', new_password: '' }))
      setBranding((prev) => ({ ...prev, ...brandingRes.data }))
      setBackups(backupsRes.data?.backups || [])
      setBackupMeta({
        retention_count: backupsRes.data?.retention_count ?? 3,
        schedule: backupsRes.data?.schedule || 'Sadece manuel',
        storage: backupsRes.data?.storage || 'Sunucu dosya sistemi'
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
      flashSaved('Genel ayarlar kaydedildi.')
    } catch (err) {
      alert(err.response?.data?.error || 'Ayarlar kaydedilemedi')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveProfile() {
    setSaving(true)
    try {
      const token = getToken()
      if (!token) {
        throw new Error('Erişim reddedildi. Token bulunamadı.')
      }
      const payload = { email: profile.email, first_name: profile.first_name, last_name: profile.last_name }
      if (profile.new_password) {
        payload.current_password = profile.current_password
        payload.new_password = profile.new_password
      }
      const { data } = await api.put('/profile', payload, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      })
      if (data?.user) localStorage.setItem('admin_user', JSON.stringify(data.user))
      setProfile((prev) => ({ ...prev, current_password: '', new_password: '' }))
      flashSaved('Admin profili guncellendi.')
    } catch (err) {
      alert(err.response?.data?.error || err.message || 'Profil guncellenemedi')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveBrandingLinks() {
    setSaving(true)
    try {
      await api.put('/branding', branding)
      await api.put('/settings', branding)
      flashSaved('Logo ve ikon guncellendi.')
    } catch (err) {
      alert(err.response?.data?.error || 'Marka ayarlari kaydedilemedi')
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
      const { data } = await api.post('/branding/upload', { type, file_name: file.name, file_data: fileData })
      const key = type === 'logo' ? 'site_logo_url' : 'site_favicon_url'
      const nextBranding = { ...branding, [key]: data.url || '' }
      setBranding(nextBranding)
      await api.put('/settings', nextBranding)
      flashSaved(type === 'logo' ? 'Logo yuklendi.' : 'Favicon yuklendi.')
    } catch (err) {
      alert(err.response?.data?.error || 'Dosya yuklenemedi')
    } finally {
      setSaving(false)
    }
  }

  async function handleCreateBackup() {
    setSaving(true)
    try {
      await api.post('/backups/create')
      await loadAll()
      flashSaved('Manuel yedek olusturuldu.')
    } catch (err) {
      alert(err.response?.data?.error || 'Yedek olusturulamadi')
    } finally {
      setSaving(false)
    }
  }

  function handleDownloadBackup(backupId) {
    if (!backupId) return
    setSaving(true)
    api.get(`/backups/${backupId}/download`, { responseType: 'blob' })
      .then((response) => {
        const disposition = String(response.headers?.['content-disposition'] || '')
        const match = disposition.match(/filename="([^"]+)"/i)
        const filename = match?.[1] || `${backupId}.tar.gz`
        const blob = new Blob([response.data], { type: response.data?.type || 'application/gzip' })
        const blobUrl = window.URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = blobUrl
        link.download = filename
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.URL.revokeObjectURL(blobUrl)
      })
      .catch((err) => {
        alert(err.response?.data?.error || 'Yedek indirilemedi')
      })
      .finally(() => {
        setSaving(false)
      })
  }

  async function handleRestoreBackup() {
    if (!restoreModal.backupId || !restoreModal.email || !restoreModal.password) return
    setSaving(true)
    try {
      await api.post('/backups/restore', { backup_id: restoreModal.backupId, email: restoreModal.email, password: restoreModal.password })
      setRestoreModal({ open: false, backupId: '', email: '', password: '' })
      await loadAll()
      flashSaved('Yedek geri yuklendi.')
    } catch (err) {
      alert(err.response?.data?.error || 'Yedek geri yuklenemedi')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
  }

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl font-bold">Ayarlar</h1>
          <p className="text-gray-400 mt-1">Profil, guvenlik, marka ayarlari ve yedekleme</p>
        </div>
        <button onClick={handleSaveSettings} disabled={saving} className="flex items-center justify-center gap-2 bg-primary hover:bg-primary/80 disabled:opacity-50 text-white font-semibold px-5 py-2.5 rounded-xl transition-all w-full sm:w-auto">
          <Save size={18} /> {saving ? 'Kaydediliyor...' : 'Genel Ayarlari Kaydet'}
        </button>
      </div>

      {saved ? <div className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-4 py-3 rounded-xl mb-6 text-sm">{saved}</div> : null}

      <div className="space-y-6">
        <section className="bg-dark-2 rounded-2xl border border-white/5 p-6">
          <div className="flex items-center gap-3 mb-6"><User size={20} className="text-cyan-400" /><h2 className="font-bold text-lg">Admin Profili ve Sifre</h2></div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <input value={profile.first_name} onChange={(e) => setProfile((s) => ({ ...s, first_name: e.target.value }))} placeholder="Ad" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={profile.last_name} onChange={(e) => setProfile((s) => ({ ...s, last_name: e.target.value }))} placeholder="Soyad" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={profile.email} onChange={(e) => setProfile((s) => ({ ...s, email: e.target.value }))} placeholder="E-posta" className="md:col-span-2 bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={profile.current_password} onChange={(e) => setProfile((s) => ({ ...s, current_password: e.target.value }))} type="password" placeholder="Mevcut sifre" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={profile.new_password} onChange={(e) => setProfile((s) => ({ ...s, new_password: e.target.value }))} type="password" placeholder="Yeni sifre" className="bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
          </div>
          <div className="mt-4"><button onClick={handleSaveProfile} className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-semibold transition-all w-full sm:w-auto">Profili Guncelle</button></div>
        </section>

        <section className="bg-dark-2 rounded-2xl border border-white/5 p-6">
          <div className="flex items-center gap-3 mb-6"><ImageIcon size={20} className="text-amber-400" /><h2 className="font-bold text-lg">Site Logo ve Ikon</h2></div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="text-sm font-semibold text-gray-400 mb-2 block">Logo Linki</label>
              <div className="flex gap-2">
                <input value={branding.site_logo_url || ''} onChange={(e) => setBranding((s) => ({ ...s, site_logo_url: e.target.value }))} placeholder="https://.../logo.png" className="flex-1 bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                <button onClick={handleSaveBrandingLinks} className="px-3 rounded-xl border border-white/10 text-gray-300 hover:text-white"><LinkIcon size={16} /></button>
              </div>
              <label className="mt-3 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-white/10 cursor-pointer hover:border-primary/50 w-full sm:w-auto"><Upload size={16} /><span className="text-sm">Dosya Yukle</span><input type="file" className="hidden" onChange={(e) => uploadBrandFile('logo', e.target.files?.[0])} /></label>
            </div>
            <div>
              <label className="text-sm font-semibold text-gray-400 mb-2 block">Favicon Linki</label>
              <div className="flex gap-2">
                <input value={branding.site_favicon_url || ''} onChange={(e) => setBranding((s) => ({ ...s, site_favicon_url: e.target.value }))} placeholder="https://.../favicon.ico" className="flex-1 bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
                <button onClick={handleSaveBrandingLinks} className="px-3 rounded-xl border border-white/10 text-gray-300 hover:text-white"><LinkIcon size={16} /></button>
              </div>
              <label className="mt-3 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-white/10 cursor-pointer hover:border-primary/50 w-full sm:w-auto"><Upload size={16} /><span className="text-sm">Dosya Yukle</span><input type="file" className="hidden" onChange={(e) => uploadBrandFile('favicon', e.target.files?.[0])} /></label>
            </div>
          </div>
        </section>

        <section className="bg-dark-2 rounded-2xl border border-white/5 p-6">
          <div className="flex items-center gap-3 mb-6"><Globe size={20} className="text-primary" /><h2 className="font-bold text-lg">Genel Ayarlar</h2></div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <input value={settings.site_name || ''} onChange={(e) => setSettings((s) => ({ ...s, site_name: e.target.value }))} placeholder="Site adi" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={settings.monthly_price || ''} onChange={(e) => setSettings((s) => ({ ...s, monthly_price: e.target.value }))} type="number" step="0.01" placeholder="Aylik abonelik" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={settings.trial_seconds || ''} onChange={(e) => setSettings((s) => ({ ...s, trial_seconds: e.target.value }))} type="number" placeholder="Gunluk ucretsiz sure" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            <input value={settings.max_daily_questions || ''} onChange={(e) => setSettings((s) => ({ ...s, max_daily_questions: e.target.value }))} type="number" placeholder="Gunluk max soru" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
          </div>
        </section>

        <section className="bg-dark-2 rounded-2xl border border-white/5 p-6">
          <div className="flex items-center gap-3 mb-6"><Shield size={20} className="text-amber-400" /><h2 className="font-bold text-lg">Guvenlik ve Kontrol</h2></div>
          <div className="space-y-4">
            <div className="flex items-center justify-between p-4 bg-dark rounded-xl border border-white/5"><div><div className="font-semibold">Bakim Modu</div><div className="text-sm text-gray-400">Site gecici olarak kapatilir</div></div><Toggle value={settings.maintenance_mode} onChange={(v) => setSettings((s) => ({ ...s, maintenance_mode: v }))} /></div>
            <div className="flex items-center justify-between p-4 bg-dark rounded-xl border border-white/5"><div><div className="font-semibold">Yeni Kayit</div><div className="text-sm text-gray-400">Yeni kullanicilar kayit olabilir</div></div><Toggle value={settings.registration_enabled} onChange={(v) => setSettings((s) => ({ ...s, registration_enabled: v }))} /></div>
          </div>
        </section>

        <section className="bg-dark-2 rounded-2xl border border-white/5 p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-6">
            <div className="flex items-center gap-3"><Database size={20} className="text-emerald-400" /><div><h2 className="font-bold text-lg">Yedekleme ve Geri Yukleme</h2><p className="text-sm text-gray-400 mt-1">Yedekler sadece bu panelden manuel alinir, Neon veritabanina yazilmaz ve sunucu diskinde temiz snapshot olarak saklanir. Son {backupMeta.retention_count} manuel yedek tutulur.</p></div></div>
            <div className="flex flex-col sm:flex-row gap-3">
              <button onClick={loadAll} className="px-4 py-2 rounded-xl border border-white/10 text-gray-300 hover:text-white inline-flex items-center justify-center gap-2"><RefreshCw size={16} /> Yenile</button>
              <button onClick={handleCreateBackup} disabled={saving} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"><Database size={16} /> Manuel Yedek Al</button>
            </div>
          </div>
          <div className="rounded-xl border border-white/5 bg-black/20 px-4 py-3 text-sm text-gray-300 mb-3">Calisma sekli: {backupMeta.schedule} • Depolama: {backupMeta.storage}</div>
          <div className="space-y-3">
            {backups.length ? backups.map((backup) => (
              <div key={backup.id} className="rounded-xl border border-white/5 bg-dark px-4 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div>
                  <div className="font-semibold">{backup.id}</div>
                  <div className="text-sm text-gray-400 mt-1">{formatDateTime(backup.created_at)} • {backup.trigger === 'scheduled' ? 'Otomatik' : 'Manuel'}</div>
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <button onClick={() => handleDownloadBackup(backup.id)} disabled={saving} className="px-4 py-2 rounded-xl border border-white/10 text-gray-300 hover:text-white disabled:opacity-50">Indir</button>
                  <button onClick={() => setRestoreModal({ open: true, backupId: backup.id, email: profile.email || '', password: '' })} disabled={saving} className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold disabled:opacity-50">Geri Yukle</button>
                </div>
              </div>
            )) : <div className="rounded-xl border border-white/5 bg-dark px-4 py-4 text-sm text-gray-400">Henuz kayitli yedek yok.</div>}
          </div>
        </section>

      </div>

      {restoreModal.open ? (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/20 bg-dark-2 p-5 sm:p-6 space-y-5">
            <div><h2 className="text-lg font-semibold">Yedek Geri Yukleme</h2><p className="text-sm text-gray-400 mt-1"><strong>{restoreModal.backupId}</strong> yedegi geri yuklenecek. Islem tum site verisini secilen manuel snapshot ile degistirir. Admin giris bilgileriniz dogrulanacaktir.</p></div>
            <label className="block space-y-2"><span className="text-sm text-gray-300">Admin E-posta</span><input value={restoreModal.email} onChange={(e) => setRestoreModal((s) => ({ ...s, email: e.target.value }))} type="email" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" /></label>
            <label className="block space-y-2"><span className="text-sm text-gray-300">Sifre</span><input value={restoreModal.password} onChange={(e) => setRestoreModal((s) => ({ ...s, password: e.target.value }))} type="password" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" /></label>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-3">
              <button onClick={() => setRestoreModal({ open: false, backupId: '', email: '', password: '' })} className="px-4 py-2 rounded-xl border border-white/10 text-gray-300 hover:text-white">Vazgec</button>
              <button onClick={handleRestoreBackup} disabled={saving || !restoreModal.email.trim() || !restoreModal.password} className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold disabled:opacity-50">Dogrula ve Geri Yukle</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
