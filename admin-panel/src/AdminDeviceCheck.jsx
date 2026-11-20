import { useState } from 'react'
import axios from 'axios'

export default function AdminDeviceCheck({ onVerified, onLogout }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState(false)

  async function verify(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { data } = await axios.post('/api/admin-access/device', { code }, {
        headers: { Authorization: 'Bearer ' + localStorage.getItem('admin_token') }
      })
      if (data.trusted) onVerified()
    } catch (err) {
      setError(err.response?.data?.error || 'Doğrulama tamamlanamadı.')
      if (['ADMIN_IP_BLOCKED', 'ADMIN_NETWORK_DENIED'].includes(err.response?.data?.code)) setBlocked(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="min-h-screen bg-dark flex items-center justify-center p-5">
      <section className="w-full max-w-sm bg-dark-2 border border-white/10 rounded-2xl p-7">
        <h1 className="text-xl font-bold mb-3">Cihazını doğrula</h1>
        <p className="text-sm text-gray-300 mb-5">Bu tarayıcıda ilk yönetici girişin için ikinci güvenlik kodunu gir.</p>
        <p className="text-sm text-gray-300 mb-5">Yanlış kod girilirse bu IP adresinin yönetim erişimi engellenir.</p>
        <form onSubmit={verify} className="space-y-4">
          <label className="block text-sm" htmlFor="deviceCode">11 haneli güvenlik kodu</label>
          <input id="deviceCode" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{11}"
            minLength={11} maxLength={11} required disabled={blocked} value={code}
            onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 11))}
            className="w-full bg-dark border border-white/10 rounded-xl p-3 text-white" />
          {error && <p role="alert" className="text-red-300 text-sm">{error}</p>}
          <button type="submit" disabled={busy || blocked} className="w-full bg-primary p-3 rounded-xl font-semibold">{busy ? 'Doğrulanıyor…' : 'Cihazı tanımla'}</button>
          <button type="button" onClick={onLogout} className="w-full border border-white/10 p-3 rounded-xl">Çıkış Yap</button>
        </form>
      </section>
    </main>
  )
}
