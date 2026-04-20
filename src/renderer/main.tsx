import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import AppShell from './AppShell'
import ReadingMode from './ReadingMode'
import './index.css'

const mode = new URLSearchParams(window.location.search).get('mode')
const isAppMode = mode === 'app'
const isReadingMode = mode === 'reading'

if (isAppMode) {
  document.documentElement.dataset.cluiMode = 'app'
} else if (isReadingMode) {
  document.documentElement.dataset.cluiMode = 'reading'
}

function Root() {
  if (isReadingMode) return <ReadingMode />
  if (isAppMode) return <AppShell />
  return <App />
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
