import React, { useEffect, useState } from 'react'
import { BrowserRouter as Router, Routes, Route, Link, useLocation, Navigate } from 'react-router-dom'
import { LayoutDashboard, BarChart3, Users, CreditCard, DownloadCloud, Mail, Flag, Settings, LogOut, Menu, X } from 'lucide-react'
import axios from 'axios'
import AdminDeviceCheck from './AdminDeviceCheck'

import Dashboard from './pages/Dashboard'
import UserManagement from './pages/Users'
import Subscriptions from './pages/Subscriptions'
import SubscriptionStatistics from './SubscriptionStatistics'
import Scraper from './pages/Scraper'
import Messages from './pages/Messages'
import QuestionReports from './pages/QuestionReports'
import SettingsPage from './pages/Settings'

function AdminLogin({ onLogin }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [pendingToken, setPendingToken] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleLogin(event) {
    event.preventDefault()
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const endpoint = pendingToken ? '/api/login/verify-2fa' : '/api/login'
      const payload = pendingToken
        ? { two_factor_token: pendingToken, otp }
        : { email, password }
      const { data } = await axios.post(endpoint, payload)

      if (data.recovery_sent) {
        setSuccess(data.message)
        setPassword('')
        return
      }

      if (data.requires_two_factor) {
        setPendingToken(data.two_factor_token || '')
        setOtp('')
        return
      }

      if (data.user?.role !== 'admin') {
        setError('Bu hesap admin yetkisine sahip degil.')
        return
      }

      localStorage.setItem('admin_token', data.token)
      localStorage.setItem('admin_user', JSON.stringify(data.user))
      await onLogin(data.user)
    } catch (err) {
      setError(err.response?.data?.error || 'Giris basarisiz')
    } finally {
      setLoading(false)
    }
  }

  function resetTwoFactorStep() {
    setPendingToken('')
    setOtp('')
    setError('')
  }

  return (
    <div className="min-h-screen bg-dark flex items-center justify-center px-4 py-6">
      <div className="bg-dark-2 rounded-2xl border border-white/10 p-6 sm:p-8 w-full max-w-sm">
        <div className="flex items-center gap-3 mb-8 justify-center">
          <img src="/icons/icon-192x192.png" alt="Logo" className="w-12 h-12 object-contain" />
          <div>
            <div className="font-bold text-xl leading-tight">Acik ve Uzaktan<br />Akademi</div>
            <div className="text-xs text-primary font-mono tracking-widest uppercase mt-1">Admin Panel</div>
          </div>
        </div>
        {error ? <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm px-4 py-3 rounded-xl mb-4">{error}</div> : null}
        {success ? <div className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-sm px-4 py-3 rounded-xl mb-4">{success}</div> : null}
        <form onSubmit={handleLogin} className="space-y-4">
          {!pendingToken ? (
            <>
              <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="Admin e-posta" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
              <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" placeholder="Sifre" className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white focus:border-primary focus:outline-none" />
            </>
          ) : (
            <>
              <div className="text-xs text-gray-400 leading-6">
                Sifre dogrulandi. Authenticator uygulamanizdaki 6 haneli 2FA kodunu girin.
              </div>
              <input
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                placeholder="6 haneli 2FA kodu"
                className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white tracking-[0.3em] focus:border-primary focus:outline-none"
              />
            </>
          )}

          <button type="submit" disabled={loading} className="w-full bg-primary hover:bg-primary/80 disabled:opacity-50 text-white font-semibold py-3 rounded-xl transition-all">
            {loading ? 'Islem suruyor...' : pendingToken ? '2FA ile Giris Yap' : 'Giris Yap'}
          </button>

          {pendingToken && (
            <button type="button" onClick={resetTwoFactorStep} className="w-full border border-white/10 text-gray-300 font-semibold py-3 rounded-xl">Geri dön</button>
          )}
        </form>
      </div>

    </div>
  )
}

const SidebarLink = ({ to, icon: Icon, children, onNavigate }) => {
  const location = useLocation()
  const isActive = location.pathname === to

  return (
    <Link
      to={to}
      onClick={onNavigate}
      className={`flex items-center gap-3 px-4 py-3 rounded-xl mb-1 transition-all ${isActive ? 'bg-primary/20 text-primary border-l-4 border-primary' : 'text-gray-400 hover:bg-white/5 hover:text-white'}`}
    >
      <Icon size={20} />
      <span className="font-semibold text-sm">{children}</span>
    </Link>
  )
}

function AdminLayout({ children, user, onLogout }) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false)

  function closeMobileNav() {
    setMobileNavOpen(false)
  }

  const navContent = (
    <>
      <div className="p-5 sm:p-6 border-b border-white/10">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="/icons/icon-192x192.png" alt="Logo" className="w-10 h-10 object-contain" />
            <div>
              <div className="font-bold text-lg leading-tight tracking-tight">Acik ve<br />Uzaktan Akademi</div>
              <div className="text-[10px] text-primary font-mono tracking-widest uppercase mt-1">Admin V2</div>
            </div>
          </div>
          <button onClick={closeMobileNav} className="lg:hidden text-gray-400 hover:text-white">
            <X size={20} />
          </button>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto p-4 flex flex-col gap-1">
        <div className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-2 mt-2 px-2">Ana Menu</div>
        <SidebarLink to="/" icon={LayoutDashboard} onNavigate={closeMobileNav}>Dashboard</SidebarLink>
        <SidebarLink to="/users" icon={Users} onNavigate={closeMobileNav}>Kullanicilar</SidebarLink>
        <SidebarLink to="/subscriptions" icon={CreditCard} onNavigate={closeMobileNav}>Abonelikler</SidebarLink>
        <SidebarLink to="/subscription-statistics" icon={BarChart3} onNavigate={closeMobileNav}>Abonelik ve Muhasebe</SidebarLink>
        <SidebarLink to="/scraper" icon={DownloadCloud} onNavigate={closeMobileNav}>Veri Cekme</SidebarLink>

        <div className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-2 mt-6 px-2">Sistem</div>
        <SidebarLink to="/question-reports" icon={Flag} onNavigate={closeMobileNav}>Hatalı Soru Bildirimleri</SidebarLink>
        <SidebarLink to="/messages" icon={Mail} onNavigate={closeMobileNav}>Iletisim Formlari</SidebarLink>
        <SidebarLink to="/settings" icon={Settings} onNavigate={closeMobileNav}>Ayarlar</SidebarLink>
      </nav>

      <div className="p-4 border-t border-white/10">
        <button onClick={onLogout} className="flex items-center gap-3 px-4 py-3 rounded-xl w-full text-red-400 hover:bg-red-400/10 transition-all font-semibold text-sm">
          <LogOut size={20} />
          Cikis Yap
        </button>
      </div>
    </>
  )

  return (
    <div className="flex min-h-screen bg-dark">
      {mobileNavOpen ? (
        <button
          type="button"
          aria-label="Menüyü kapat"
          onClick={closeMobileNav}
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
        />
      ) : null}

      <aside className="hidden lg:flex w-64 border-r border-white/10 bg-dark-2 flex-col flex-shrink-0">
        {navContent}
      </aside>

      <aside className={`fixed inset-y-0 left-0 z-50 w-[86vw] max-w-xs border-r border-white/10 bg-dark-2 flex flex-col transform transition-transform duration-200 lg:hidden ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        {navContent}
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto bg-dark">
        <header className="h-16 border-b border-white/10 bg-dark-2/50 backdrop-blur sticky top-0 z-30 flex items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button onClick={() => setMobileNavOpen(true)} className="lg:hidden w-10 h-10 rounded-xl border border-white/10 flex items-center justify-center text-gray-300">
              <Menu size={18} />
            </button>
            <div className="text-gray-400 text-sm truncate">Hos geldiniz, <strong className="text-white">{user?.first_name || 'Admin'}</strong></div>
          </div>
          <div className="flex items-center gap-4">
            <div className="w-8 h-8 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold border border-primary/30">
              {(user?.first_name || 'A')[0].toUpperCase()}
            </div>
          </div>
        </header>
        <div className="p-4 sm:p-6 lg:p-8">{children}</div>
      </main>
    </div>
  )
}

function App() {
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(true)
  const [trusted, setTrusted] = useState(false)

  useEffect(() => {
    let cancelled = false
    const token = localStorage.getItem('admin_token')
    const stored = localStorage.getItem('admin_user')
    if (!token || !stored) {
      setChecking(false)
      return
    }
    axios.get('/api/admin-access/device', { headers: { Authorization: 'Bearer ' + token } })
      .then(({ data }) => {
        if (cancelled) return
        setUser(JSON.parse(stored))
        setTrusted(Boolean(data.trusted))
      })
      .catch(() => {
        localStorage.removeItem('admin_token')
        localStorage.removeItem('admin_user')
      })
      .finally(() => { if (!cancelled) setChecking(false) })
    return () => { cancelled = true }
  }, [])

  async function handleLogin(nextUser) {
    const token = localStorage.getItem('admin_token')
    const { data } = await axios.get('/api/admin-access/device', { headers: { Authorization: 'Bearer ' + token } })
    setUser(nextUser)
    setTrusted(Boolean(data.trusted))
  }

  function handleLogout() {
    localStorage.removeItem('admin_token')
    localStorage.removeItem('admin_user')
    setUser(null)
    setTrusted(false)
  }

  if (checking) {
    return (
      <div className="min-h-screen bg-dark flex items-center justify-center">
        <div className="flex flex-col items-center gap-4 text-gray-300">
          <div className="w-10 h-10 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <div className="text-sm">Admin paneli yukleniyor...</div>
        </div>
      </div>
    )
  }

  if (!user) return <AdminLogin onLogin={handleLogin} />
  if (!trusted) return <AdminDeviceCheck onVerified={() => setTrusted(true)} onLogout={handleLogout} />

  return (
    <Router basename="/admin">
      <AdminLayout user={user} onLogout={handleLogout}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/users" element={<UserManagement />} />
          <Route path="/subscriptions" element={<Subscriptions />} />
          <Route path="/subscription-statistics" element={<SubscriptionStatistics />} />
          <Route path="/scraper" element={<Scraper />} />
          <Route path="/question-reports" element={<QuestionReports />} />
          <Route path="/messages" element={<Messages />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </AdminLayout>
    </Router>
  )
}

export default App
