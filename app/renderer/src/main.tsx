import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.js'
import { CrashGuard } from './ui/Trouble.js'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="window-drag" />
    <CrashGuard>
      <App />
    </CrashGuard>
  </StrictMode>
)
