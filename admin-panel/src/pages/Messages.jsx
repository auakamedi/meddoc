import React, { useEffect, useState } from 'react'
import { CheckCheck, Mail, Send, Trash2 } from 'lucide-react'
import api from '../api'

const SOURCE_OPTIONS = [
    { key: 'all', label: 'Tum Kaynaklar' },
    { key: 'login', label: 'Login' },
    { key: 'register', label: 'Register' },
    { key: 'feedback', label: 'Geri Bildirim' },
    { key: 'question', label: 'Hatal\u0131 Soru Bildirimleri' }
]

function extractSource(subject = '') {
    const match = String(subject).match(/^\[(.+?)\]\s*/);
    return match ? match[1].toLowerCase() : 'feedback';
}

function cleanSubject(subject = '') {
    return String(subject).replace(/^\[(.+?)\]\s*/, '') || 'Konu yok';
}

export default function Messages() {
    const [messages, setMessages] = useState([])
    const [selected, setSelected] = useState(null)
    const [replyText, setReplyText] = useState('')
    const [loading, setLoading] = useState(true)
    const [sourceFilter, setSourceFilter] = useState('all')

    useEffect(() => { loadMessages() }, [sourceFilter])

    function buildConversationItems(message) {
        const conversation = [{
            id: `root-${message.id}`,
            sender_type: 'user',
            body: message.message,
            created_at: message.created_at
        }]

        if (Array.isArray(message.replies)) {
            conversation.push(...message.replies)
        }

        const hasLegacyAdminReply = message.admin_reply
            && !conversation.some((entry) => entry.sender_type === 'admin' && String(entry.body || '').trim() === String(message.admin_reply || '').trim())

        if (hasLegacyAdminReply) {
            conversation.push({
                id: `legacy-admin-${message.id}`,
                sender_type: 'admin',
                body: message.admin_reply,
                created_at: message.created_at
            })
        }

        return conversation
    }

    async function loadMessages(options = {}) {
        const { preserveSelection = false } = options
        setLoading(true)
        try {
            const params = sourceFilter === 'all' ? {} : { source: sourceFilter }
            const { data } = await api.get('/messages', { params })
            const nextMessages = data.messages || []
            setMessages(nextMessages)
            if (selected?.id) {
                const nextSelected = nextMessages.find((message) => message.id === selected.id) || null
                setSelected(nextSelected)
                if (nextSelected) setReplyText('')
            }
        } catch (err) {
            console.error(err)
        } finally {
            setLoading(false)
        }
    }

    async function loadThread(messageId, options = {}) {
        const { markRead = false } = options
        try {
            if (markRead) {
                await api.put(`/messages/${messageId}/status`, { status: 'read' }).catch(() => { })
            }

            const { data } = await api.get(`/messages/${messageId}/thread`)
            const thread = data?.message || null
            setSelected(thread)
            if (markRead) {
                setMessages((prev) => prev.map((entry) => (
                    entry.id === messageId
                        ? { ...entry, status: thread?.status || 'read', unread_user_reply_count: 0, replies: thread?.replies || entry.replies || [] }
                        : entry
                )))
            }
        } catch (err) {
            console.error(err)
        }
    }

    async function openMessage(message) {
        setReplyText('')
        await loadThread(message.id, { markRead: true })
    }

    async function sendReply() {
        if (!replyText.trim() || !selected) return
        try {
            await api.put(`/messages/${selected.id}/reply`, { reply: replyText })
            setReplyText('')
            await loadThread(selected.id)
            await loadMessages({ preserveSelection: true })
        } catch (err) {
            alert(err.response?.data?.error || 'Hata')
        }
    }

    async function deleteMessage(id) {
        if (!confirm('Bu mesaji silmek istediginize emin misiniz?')) return
        try {
            await api.delete(`/messages/${id}`)
            setMessages((prev) => prev.filter((message) => message.id !== id))
            if (selected?.id === id) setSelected(null)
        } catch (err) {
            console.error(err)
        }
    }

    async function markAllRead() {
        const unread = messages.filter((message) => message.status === 'unread')
        for (const message of unread) {
            try {
                await api.put(`/messages/${message.id}/status`, { status: 'read' })
            } catch {
                // ignore individual failures and continue the bulk action
            }
        }
        loadMessages()
    }

    function statusBadge(status) {
        const styles = {
            unread: 'bg-primary/20 text-primary',
            read: 'bg-gray-500/20 text-gray-400',
            replied: 'bg-emerald-500/20 text-emerald-400'
        }
        const labels = {
            unread: 'Okunmadi',
            read: 'Okundu',
            replied: 'Yanitlandi'
        }

        return (
            <span className={`text-xs font-bold px-3 py-1 rounded-full ${styles[status] || styles.read}`}>
                {labels[status] || status}
            </span>
        )
    }

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
        )
    }

    return (
        <div>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
                <div>
                    <h1 className="text-2xl font-bold">Iletisim Formlari</h1>
                    <p className="text-gray-400 mt-1">{messages.length} mesaj</p>
                </div>
                <button onClick={markAllRead} className="flex items-center justify-center gap-2 text-gray-400 hover:text-white transition-all text-sm w-full sm:w-auto">
                    <CheckCheck size={16} /> Tumunu Okundu Isaretle
                </button>
            </div>

            <div className="flex flex-wrap gap-2 mb-6">
                {SOURCE_OPTIONS.map((option) => (
                    <button
                        key={option.key}
                        onClick={() => setSourceFilter(option.key)}
                        className={`px-3 py-2 rounded-xl text-sm font-semibold transition-all border ${sourceFilter === option.key
                            ? 'bg-primary/20 text-primary border-primary/40'
                            : 'bg-dark-2 text-gray-400 border-white/10 hover:text-white hover:border-white/20'
                            }`}
                    >
                        {option.label}
                    </button>
                ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-1 space-y-2 max-h-[60vh] lg:max-h-[70vh] overflow-y-auto pr-1 lg:pr-2">
                    {messages.map((message) => (
                        <div
                            key={message.id}
                            onClick={() => openMessage(message)}
                            className={`bg-dark-2 rounded-xl border p-4 cursor-pointer transition-all ${selected?.id === message.id ? 'border-primary' : 'border-white/5 hover:border-white/10'} ${message.status === 'unread' ? 'border-l-4 border-l-primary' : ''}`}
                        >
                            <div className="flex items-start justify-between gap-3 mb-2">
                                <span className="font-semibold text-sm truncate min-w-0">{message.sender_name}</span>
                                {statusBadge(message.status)}
                            </div>
                            <div className="flex items-center justify-between gap-3">
                                <div className="text-sm text-gray-400 truncate">{cleanSubject(message.subject)}</div>
                                <span className="text-[10px] uppercase tracking-wide text-gray-500">{extractSource(message.subject)}</span>
                            </div>
                            <div className="text-xs text-gray-500 mt-2">
                                {new Date(message.created_at).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                            </div>
                            {message.unread_user_reply_count > 0 && (
                                <div className="text-[11px] text-amber-300 mt-2">
                                    {message.unread_user_reply_count} yeni kullanıcı mesajı
                                </div>
                            )}
                        </div>
                    ))}
                    {messages.length === 0 && (
                        <div className="text-center py-12 text-gray-400">Henüz mesaj yok.</div>
                    )}
                </div>

                <div className="lg:col-span-2">
                    {selected ? (
                        <div className="bg-dark-2 rounded-2xl border border-white/5 p-6">
                            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-6">
                                <div>
                                    <div className="flex items-center gap-3 mb-1">
                                        <h3 className="text-lg font-bold">{cleanSubject(selected.subject)}</h3>
                                        <span className="text-[10px] uppercase tracking-wide text-gray-500">{extractSource(selected.subject)}</span>
                                    </div>
                                    <div className="text-sm text-gray-400 mt-1">
                                        {selected.sender_name} - <span className="text-gray-500">{selected.sender_email}</span>
                                    </div>
                                    <div className="text-xs text-gray-500 mt-1">{new Date(selected.created_at).toLocaleString('tr-TR')}</div>
                                </div>
                                <button onClick={() => deleteMessage(selected.id)} className="p-2 rounded-lg hover:bg-red-500/10 text-gray-400 hover:text-red-400 transition-all self-end sm:self-auto">
                                    <Trash2 size={18} />
                                </button>
                            </div>

                            <div className="space-y-3 mb-6">
                                {buildConversationItems(selected).map((entry) => {
                                    const isAdmin = entry.sender_type === 'admin'
                                    return (
                                        <div key={entry.id || `${entry.sender_type}-${entry.created_at}`} className={`rounded-xl border p-4 ${isAdmin ? 'bg-primary/5 border-primary/20' : 'bg-dark border-white/5'}`}>
                                            <div className="flex items-center justify-between gap-3 mb-2">
                                                <div className={`text-xs font-bold ${isAdmin ? 'text-primary' : 'text-gray-400'}`}>
                                                    {isAdmin ? 'Admin' : 'Kullanıcı'}
                                                </div>
                                                <div className="text-[11px] text-gray-500">
                                                    {entry.created_at ? new Date(entry.created_at).toLocaleString('tr-TR') : ''}
                                                </div>
                                            </div>
                                            <div className="whitespace-pre-wrap text-gray-300 leading-relaxed">
                                                {entry.body}
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>

                            <div>
                                <label className="text-sm font-bold text-gray-400 mb-2 block">Mesaj Yaz</label>
                                <textarea
                                    value={replyText}
                                    onChange={(event) => setReplyText(event.target.value)}
                                    placeholder="Konuşmaya yanıt yazın..."
                                    rows={4}
                                    className="w-full bg-dark border border-white/10 rounded-xl px-4 py-3 text-white placeholder:text-gray-500 focus:border-primary focus:outline-none resize-none"
                                />
                                <div className="flex justify-end mt-3">
                                    <button onClick={sendReply} disabled={!replyText.trim()} className="flex items-center justify-center gap-2 bg-primary hover:bg-primary/80 disabled:opacity-50 text-white font-semibold px-5 py-2.5 rounded-xl transition-all w-full sm:w-auto">
                                        <Send size={16} /> Yanitla
                                    </button>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="bg-dark-2 rounded-2xl border border-white/5 p-12 text-center">
                            <Mail size={48} className="text-gray-600 mx-auto mb-4" />
                            <p className="text-gray-400">Bir mesaj secin</p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
