import React, { useEffect, useState } from 'react'
import { Users, UserCheck, UserPlus, MessageSquare, FileText, HelpCircle } from 'lucide-react'
import api from '../api'

const StatCard = ({ title, value, icon: Icon, colorClass }) => (
    <div className="bg-dark-2 rounded-2xl p-6 border border-white/5 hover:border-white/10 transition-all">
        <div className="flex items-center justify-between mb-4">
            <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${colorClass}`}>
                <Icon size={22} />
            </div>
        </div>
        <div className="text-3xl font-bold mb-1">{value}</div>
        <div className="text-sm text-gray-400">{title}</div>
    </div>
)

export default function Dashboard() {
    const [metrics, setMetrics] = useState(null)
    const [loading, setLoading] = useState(true)

    const [stale, setStale] = useState(false)

    useEffect(() => {
        const controller = new AbortController()
        let pending = false
        async function loadMetrics() {
            if (pending || document.hidden || controller.signal.aborted) return
            pending = true
            try {
                const { data } = await api.get('/dashboard/metrics', { signal: controller.signal, timeout: 10000 })
                if (controller.signal.aborted) return
                setMetrics(data)
                setStale(false)
            } catch {
                if (!controller.signal.aborted) setStale(true)
            } finally {
                pending = false
                if (!controller.signal.aborted) setLoading(false)
            }
        }

        loadMetrics()
        const interval = setInterval(loadMetrics, 15000)
        document.addEventListener('visibilitychange', loadMetrics)
        window.addEventListener('focus', loadMetrics)
        return () => {
            controller.abort()
            clearInterval(interval)
            document.removeEventListener('visibilitychange', loadMetrics)
            window.removeEventListener('focus', loadMetrics)
        }
    }, [])

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
        )
    }

    const m = metrics || {}

    return (
        <div>
            <div className="mb-8">
                <h1 className="text-2xl font-bold">Dashboard</h1>
                <p className="text-gray-400 mt-1">Platform genel durumu</p>
                {stale && <p role="status" className="mt-2 text-sm text-amber-400">{metrics ? 'Güncelleme alınamadı. Son alınan veriler gösteriliyor.' : 'Veriler alınamadı. Yeniden deneniyor.'}</p>}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <StatCard title="Toplam Kullanici" value={m.totalUsers ?? '—'} icon={Users} colorClass="bg-primary/20 text-primary" />
                <StatCard title="Aktif Premium" value={m.activePremium ?? '—'} icon={UserCheck} colorClass="bg-emerald-500/20 text-emerald-400" />
                <StatCard title="Bugun Kayit" value={m.todayRegistrations ?? '—'} icon={UserPlus} colorClass="bg-amber-500/20 text-amber-400" />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-6">
                <StatCard title="Toplam Soru" value={m.totalQuestions ?? '—'} icon={HelpCircle} colorClass="bg-violet-500/20 text-violet-400" />
                <StatCard title="Toplam Sinav" value={m.totalExams ?? '—'} icon={FileText} colorClass="bg-cyan-500/20 text-cyan-400" />
                <StatCard title="Okunmamis Mesaj" value={m.unreadMessages ?? '—'} icon={MessageSquare} colorClass="bg-orange-500/20 text-orange-400" />
            </div>
        </div>
    )
}
