import React, { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('Admin root crash:', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-dark text-white flex items-center justify-center p-6">
          <div className="w-full max-w-2xl rounded-2xl border border-red-500/20 bg-dark-2 p-6">
            <h1 className="text-2xl font-bold text-red-400 mb-3">Admin paneli yüklenemedi</h1>
            <p className="text-gray-300 mb-4">İstemci tarafında bir çalışma zamanı hatası oluştu.</p>
            <pre className="text-xs text-red-300 whitespace-pre-wrap break-words overflow-auto max-h-[50vh]">
              {String(this.state.error?.stack || this.state.error?.message || this.state.error)}
            </pre>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </StrictMode>,
)
