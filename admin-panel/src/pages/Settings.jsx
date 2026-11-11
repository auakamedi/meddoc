import React, { useEffect, useState } from 'react'
import { Save, Globe, Shield, ToggleLeft, ToggleRight, User, Image as ImageIcon, Link as LinkIcon, Upload } from 'lucide-react'
import api, { getToken } from '../api'

function Toggle({ value, onChange }) {
  const isOn = value === 'true' || value === true
  return <button type="button" onClick={() => onChange(String(!isOn))}>{isOn ? <ToggleRight size={28} className="text-primary" /> : <ToggleLeft size={28} className="text-gray-500" />}</button>
}

export default function Settings() {
  const [settings, setSettings] = useState({ monthly_price: '49.99', trial_seconds: '600', site_name: 'Acik ve Uzaktan Akademi', maintenance_mode: 'false', registration_enabled: 'true', max_daily_questions: '100' })
  const [profile, setProfile] = useState({ email: '', first_name: '', last_name: '', current_password: '', new_password: '' })
  const [branding, setBranding] = useState({ site_logo_url: '', site_favicon_url: '' })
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
      const [settingsRes, profileRes, brandingRes] = await Promise.all([
        api.get('/settings'),
        api.get('/profile'),
        api.get('/branding')
      ])
      setSettings((prev) => ({ ...prev, ...settingsRes.data }))
      setProfile((prev) => ({ ...prev, email: profileRes.data?.email || '', first_name: profileRes.data?.first_name || '', last_name: profileRes.data?.last_name || '', current_password: '', new_password: '' }))
      setBranding((prev) => ({ ...prev, ...brandingRes.data }))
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

  if (loading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
  }

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl font-bold">Ayarlar</h1>
          <p className="text-gray-400 mt-1">Profil, guvenlik ve marka ayarlari</p>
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

      </div>

    </div>
  )
}
